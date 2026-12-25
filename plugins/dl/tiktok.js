import axios from 'axios';
import { exec } from 'child_process';
import { promisify } from 'util';
import fs from 'fs';
import path from 'path';
import crypto from 'crypto';
import { fileURLToPath } from 'url';
import { pipeline } from 'stream/promises';

const execAsync = promisify(exec);

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const tmp = path.join(__dirname, '../../tmp');

// ==========================================
// CONFIGURACIÓN
// ==========================================

const STAR_API_KEY = 'star-2a5504bb0c0466eaf4980e5879a3757d';

const MAX_INPUT_MB = 500;
const MAX_SIZE_MB = 60;

if (!fs.existsSync(tmp)) {
    fs.mkdirSync(tmp, { recursive: true });
}

// ==========================================
// VALIDAR URL
// ==========================================

function validateTikTokUrl(url) {
    if (!url) return null;

    try {
        const parsed = new URL(
            url.startsWith('http') ? url : `https://${url}`
        );

        const hostname = parsed.hostname.toLowerCase();

        const validDomains = [
            'tiktok.com',
            'www.tiktok.com',
            'vm.tiktok.com',
            'vt.tiktok.com',
            'm.tiktok.com'
        ];

        if (
            !validDomains.includes(hostname) &&
            !hostname.endsWith('.tiktok.com')
        ) {
            return null;
        }

        return parsed.href;

    } catch {
        return null;
    }
}

// ==========================================
// BUSCAR ENLACE DEL VÍDEO
// ==========================================

function findVideoUrl(data) {
    const priorityKeys = [
        'play',
        'hdplay',
        'video',
        'videoUrl',
        'video_url',
        'downloadUrl',
        'download_url',
        'nowm',
        'no_watermark'
    ];

    function search(obj, depth = 0) {
        if (!obj || depth > 8) return null;

        if (typeof obj === 'string') {
            if (/^https?:\/\//i.test(obj)) {
                return obj;
            }

            return null;
        }

        if (Array.isArray(obj)) {
            for (const item of obj) {
                const found = search(item, depth + 1);
                if (found) return found;
            }

            return null;
        }

        if (typeof obj !== 'object') return null;

        for (const key of priorityKeys) {
            if (obj[key]) {
                const found = search(obj[key], depth + 1);
                if (found) return found;
            }
        }

        for (const [key, value] of Object.entries(obj)) {
            if (
                typeof value === 'string' &&
                /^https?:\/\//i.test(value) &&
                /video|play|download|media|url|nowm/i.test(key)
            ) {
                return value;
            }
        }

        for (const value of Object.values(obj)) {
            if (typeof value === 'object' && value !== null) {
                const found = search(value, depth + 1);
                if (found) return found;
            }
        }

        return null;
    }

    return search(data);
}

// ==========================================
// STARAPI
// ==========================================

async function downloadTikTokNormal(url) {
    try {
        const apiUrl = 'https://starapi-mocha.vercel.app/download/tiktok';

        const { data } = await axios.get(apiUrl, {
            params: {
                url,
                apikey: STAR_API_KEY
            },
            headers: {
                'User-Agent': 'Mozilla/5.0',
                'Accept': 'application/json'
            },
            timeout: 45000
        });

        console.log(
            '[STAR API RESPONSE]',
            JSON.stringify(data, null, 2)
        );

        if (!data) {
            throw new Error('La API no devolvió información.');
        }

        if (
            data.success === false ||
            data.status === false ||
            data.error
        ) {
            throw new Error(
                data.message ||
                data.msg ||
                data.error ||
                'StarAPI rechazó la petición.'
            );
        }

        const videoUrl = findVideoUrl(data);

        if (!videoUrl) {
            throw new Error(
                'No se encontró el enlace del vídeo en la respuesta de StarAPI.'
            );
        }

        const d = data.data || data.result || data;

        const author = d.author || d.user || {};

        return {
            videoUrl,

            title:
                d.title ||
                d.description ||
                d.desc ||
                'Sin título',

            authorNick:
                author.nickname ||
                author.unique_id ||
                author.username ||
                (typeof author === 'string' ? author : null) ||
                'Desconocido',

            likes:
                d.likes ??
                d.digg_count ??
                d.like_count,

            shares:
                d.shares ??
                d.share_count,

            downloads:
                d.downloads ??
                d.download_count,

            comments:
                d.comments ??
                d.comment_count
        };

    } catch (error) {
        console.error(
            '[STAR API ERROR]',
            error.response?.data || error.message
        );

        throw new Error(
            `StarAPI: ${
                error.response?.data?.message ||
                error.response?.data?.msg ||
                error.message
            }`
        );
    }
}

// ==========================================
// DESCARGAR ARCHIVO
// ==========================================

async function descargarAArchivo(url, destPath) {
    const response = await axios.get(url, {
        responseType: 'stream',
        timeout: 120000,
        maxRedirects: 10,
        headers: {
            'User-Agent': 'Mozilla/5.0'
        }
    });

    await pipeline(
        response.data,
        fs.createWriteStream(destPath)
    );
}

// ==========================================
// VALIDAR VÍDEO
// ==========================================

async function validarSalida(outP) {
    if (
        !fs.existsSync(outP) ||
        fs.statSync(outP).size === 0
    ) {
        throw new Error(
            `FFmpeg generó un archivo vacío: ${outP}`
        );
    }

    const { stdout } = await execAsync(
        `ffprobe -v error -show_entries format=duration -of default=noprint_wrappers=1:nokey=1 "${outP}"`
    );

    const duration = parseFloat(stdout.trim());

    if (!duration || duration <= 0) {
        throw new Error(
            `El vídeo procesado está corrupto: ${outP}`
        );
    }
}

// ==========================================
// PROCESAR VÍDEO
// ==========================================

async function processVideoFile(inputP, outP) {
    const originalSizeMB =
        fs.statSync(inputP).size / (1024 * 1024);

    if (originalSizeMB <= MAX_SIZE_MB) {
        await execAsync(
            `ffmpeg -y -fflags +genpts -i "${inputP}" -c copy -avoid_negative_ts make_zero -movflags +faststart "${outP}"`,
            {
                timeout: 300000,
                maxBuffer: 1024 * 1024 * 20
            }
        );

        await validarSalida(outP);
        return;
    }

    const { stdout: fpsRaw } = await execAsync(
        `ffprobe -v error -select_streams v:0 -show_entries stream=r_frame_rate -of default=noprint_wrappers=1:nokey=1 "${inputP}"`
    );

    const fps = fpsRaw.trim() || '30/1';

    let scaleFilter = '';

    if (originalSizeMB > 150) {
        scaleFilter = `-vf "scale='min(854,iw)':-2"`;
    } else if (originalSizeMB > 100) {
        scaleFilter = `-vf "scale='min(1280,iw)':-2"`;
    }

    await execAsync(
        `ffmpeg -y -fflags +genpts -i "${inputP}" ${scaleFilter} -r ${fps} -threads 2 ` +
        `-c:v libx264 -preset ultrafast -crf 28 ` +
        `-c:a aac -b:a 96k ` +
        `-avoid_negative_ts make_zero -movflags +faststart "${outP}"`,
        {
            maxBuffer: 1024 * 1024 * 20,
            timeout: 600000
        }
    );

    await validarSalida(outP);
}

// ==========================================
// COMANDO TIKTOK
// ==========================================

export default {
    name: ['tiktok', 'tt'],

    description: 'Descarga videos de TikTok rápido',

    category: 'dl',

    groupOnly: false,

    async run({
        sock,
        from,
        msg,
        args,
        usedPrefix,
        cmdName,
        reply,
        react
    }) {

        if (!args[0]) {
            return await reply({
                text:
                    `🎵 Por favor, ingresa un enlace de TikTok.\n\n` +
                    `📝 *Ejemplo:*\n` +
                    `${usedPrefix}${cmdName} https://www.tiktok.com/@usuario/video/1234567890`
            });
        }

        const tiktokUrl = validateTikTokUrl(args[0]);

        if (!tiktokUrl) {
            return await reply({
                text:
                    `❌ *URL de TikTok inválida.*\n\n` +
                    `Enlaces admitidos:\n` +
                    `• www.tiktok.com\n` +
                    `• vm.tiktok.com\n` +
                    `• vt.tiktok.com`
            });
        }

        await react('🔄');

        await reply({
            text: '⏳ Descargando vídeo de TikTok...'
        });

        const id = crypto.randomBytes(8).toString('hex');

        const inputP = path.join(tmp, `tt_${id}.mp4`);
        const outP = path.join(tmp, `tt_${id}_out.mp4`);

        try {
            const result = await downloadTikTokNormal(tiktokUrl);

            if (!result.videoUrl) {
                throw new Error('No se encontró el enlace del vídeo.');
            }

            await descargarAArchivo(result.videoUrl, inputP);

            if (!fs.existsSync(inputP)) {
                throw new Error('No se pudo guardar el vídeo.');
            }

            const sizeMB =
                fs.statSync(inputP).size / (1024 * 1024);

            if (sizeMB === 0) {
                throw new Error('El vídeo descargado está vacío.');
            }

            if (sizeMB > MAX_INPUT_MB) {
                throw new Error(
                    `El vídeo pesa ${sizeMB.toFixed(0)} MB. Límite: ${MAX_INPUT_MB} MB.`
                );
            }

            if (sizeMB > MAX_SIZE_MB) {
                await reply({
                    text:
                        `⏳ El vídeo pesa ${sizeMB.toFixed(0)} MB.\n` +
                        `Comprimiendo antes de enviarlo...`
                });
            }

            let finalPath = inputP;

            try {
                await processVideoFile(inputP, outP);
                finalPath = outP;

            } catch (error) {
                console.error(
                    '[FFMPEG ERROR]',
                    error.stack || error.message
                );

                if (sizeMB > MAX_SIZE_MB) {
                    throw new Error(
                        'No se pudo comprimir el vídeo y supera el límite de envío sin comprimir.'
                    );
                }

                console.log(
                    '[TIKTOK] Enviando vídeo original.'
                );
            }

            const titulo =
                String(result.title || 'Sin título')
                    .trim()
                    .slice(0, 500);

            const caption =
                `☑ *Video de TikTok descargado*\n` +
                `─╮\n` +
                `   ╰━━━━━━(☆)━━━━━━─╮\n` +
                `*👤 ᴀᴜᴛᴏʀ:* ${result.authorNick}\n` +
                `*♡ ʟɪᴋᴇs:* ${result.likes ?? 'N/A'}\n` +
                `*⌲ sʜᴀʀᴇ:* ${result.shares ?? 'N/A'}\n` +
                `*⎙ sᴀᴠᴇ:* ${result.downloads ?? 'N/A'}\n` +
                `*○ ᴄᴏᴍᴍᴇɴᴛ:* ${result.comments ?? 'N/A'}\n` +
                `*📹 ᴛɪᴛᴜʟᴏ:* ${titulo}`;

            await sock.sendMessage(
                from,
                {
                    video: {
                        url: finalPath
                    },
                    mimetype: 'video/mp4',
                    fileName: 'tiktok.mp4',
                    caption
                },
                {
                    quoted: msg
                }
            );

            await react('✅');

        } catch (error) {
            console.error(
                '[TIKTOK ERROR]',
                error.stack || error
            );

            await react('❌');

            await reply({
                text:
                    `❌ *Error al descargar TikTok*\n\n` +
                    `${error.message}`
            });

        } finally {
            try {
                if (fs.existsSync(inputP)) {
                    fs.unlinkSync(inputP);
                }
            } catch {}

            try {
                if (fs.existsSync(outP)) {
                    fs.unlinkSync(outP);
                }
            } catch {}
        }
    }
};