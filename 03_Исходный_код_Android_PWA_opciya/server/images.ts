/**
 * Серверная обработка изображений чата (Этап 4).
 *
 * Раньше флаг `exifStripped` принимался от клиента на веру, а содержимое
 * base64 никак не проверялось. Теперь сервер:
 *  1) проверяет magic bytes и соответствие заявленному MIME (подмена файла отсекается);
 *  2) ограничивает размер;
 *  3) вырезает метаданные самостоятельно:
 *     - JPEG: сегменты APP1 (EXIF/XMP), APP13 (IPTC), COM;
 *     - PNG: текстовые/EXIF/временные чанки (tEXt, zTXt, iTXt, eXIf, tIME);
 *     - WebP: чанки EXIF и XMP;
 *  4) возвращает очищенный data URL и честный размер.
 *
 * Реализация без нативных зависимостей: работаем на уровне контейнеров,
 * поэтому пиксели не декодируются — полосы/metadata не портятся.
 */

export const MAX_ATTACHMENT_BYTES = 5 * 1024 * 1024;
export const ALLOWED_IMAGE_MIME = ['image/jpeg', 'image/png', 'image/webp'] as const;
export type AllowedImageMime = (typeof ALLOWED_IMAGE_MIME)[number];

export interface SanitizedImage {
  ok: true;
  mimeType: AllowedImageMime;
  dataUrl: string;
  sizeBytes: number;
  removedBytes: number;
  removedTags: string[];
}

export interface ImageRejection {
  ok: false;
  code: string;
  message: string;
}

const MIME_BY_MAGIC: Array<{ mime: AllowedImageMime; test: (b: Buffer) => boolean }> = [
  {
    mime: 'image/jpeg',
    test: (b) => b.length > 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff,
  },
  {
    mime: 'image/png',
    test: (b) =>
      b.length > 8 &&
      b[0] === 0x89 &&
      b[1] === 0x50 &&
      b[2] === 0x4e &&
      b[3] === 0x47 &&
      b[4] === 0x0d &&
      b[5] === 0x0a &&
      b[6] === 0x1a &&
      b[7] === 0x0a,
  },
  {
    mime: 'image/webp',
    test: (b) =>
      b.length > 12 &&
      b.toString('ascii', 0, 4) === 'RIFF' &&
      b.toString('ascii', 8, 12) === 'WEBP',
  },
];

/** Разбор data URL: `data:image/png;base64,...` → mime + буфер. */
export function decodeDataUrl(
  dataUrl: string,
): { mime: string; buffer: Buffer } | null {
  const match = /^data:([\w/+.-]+);base64,([A-Za-z0-9+/=\s]+)$/.exec(dataUrl);
  if (!match) return null;
  try {
    return { mime: match[1].toLowerCase(), buffer: Buffer.from(match[2], 'base64') };
  } catch {
    return null;
  }
}

export function detectMime(buffer: Buffer): AllowedImageMime | null {
  for (const entry of MIME_BY_MAGIC) {
    if (entry.test(buffer)) return entry.mime;
  }
  return null;
}

/**
 * JPEG: оставляем SOI, таблицы/кадры/данные; выкидываем APP1 (EXIF/XMP),
 * APP13 (IPTC/Photoshop), COM (комментарии). APP0 (JFIF) и APP2 (ICC) сохраняем.
 */
function stripJpeg(input: Buffer): { out: Buffer; removed: string[] } {
  const removed: string[] = [];
  const parts: Buffer[] = [input.subarray(0, 2)]; // SOI
  let i = 2;

  while (i + 4 <= input.length) {
    if (input[i] !== 0xff) {
      // Не маркер — копируем остаток как есть (нестандартный поток)
      parts.push(input.subarray(i));
      i = input.length;
      break;
    }
    const marker = input[i + 1];
    // Маркеры без длины: TEM, RST0-7, SOI, EOI
    if (marker === 0xd9) {
      parts.push(input.subarray(i));
      i = input.length;
      break;
    }
    if (marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7) || marker === 0xd8) {
      parts.push(input.subarray(i, i + 2));
      i += 2;
      continue;
    }
    const length = input.readUInt16BE(i + 2);
    const end = i + 2 + length;
    if (length < 2 || end > input.length) {
      parts.push(input.subarray(i));
      i = input.length;
      break;
    }
    const isApp1 = marker === 0xe1;
    const isApp13 = marker === 0xed;
    const isCom = marker === 0xfe;
    if (isApp1 || isApp13 || isCom) {
      const label = isApp1 ? 'EXIF/XMP (APP1)' : isApp13 ? 'IPTC (APP13)' : 'COM';
      removed.push(label);
    } else {
      parts.push(input.subarray(i, end));
    }
    i = end;
    if (marker === 0xda) {
      // Начало сжатых данных — дальше энтропийный поток, копируем остаток
      parts.push(input.subarray(i));
      i = input.length;
      break;
    }
  }

  return { out: Buffer.concat(parts), removed };
}

/** PNG: вырезаем метаданные-чанки, оставляя критичные и полезные (gAMA, iCCP, sRGB). */
function stripPng(input: Buffer): { out: Buffer; removed: string[] } {
  const removed: string[] = [];
  const parts: Buffer[] = [input.subarray(0, 8)]; // сигнатура
  let i = 8;
  const drop = new Set(['tEXt', 'zTXt', 'iTXt', 'eXIf', 'tIME', 'oFFs', 'pCAL', 'sPLT']);

  while (i + 12 <= input.length) {
    const length = input.readUInt32BE(i);
    const type = input.toString('ascii', i + 4, i + 8);
    const end = i + 12 + length;
    if (end > input.length) break;
    if (drop.has(type)) {
      removed.push(type);
    } else {
      parts.push(input.subarray(i, end));
    }
    i = end;
    if (type === 'IEND') break;
  }
  if (i < input.length) parts.push(input.subarray(i));
  return { out: Buffer.concat(parts), removed };
}

/** WebP: RIFF-чанки; выкидываем EXIF и XMP, пересчитываем размер RIFF. */
function stripWebp(input: Buffer): { out: Buffer; removed: string[] } {
  const removed: string[] = [];
  const parts: Buffer[] = [];
  let i = 12;
  while (i + 8 <= input.length) {
    const fourcc = input.toString('ascii', i, i + 4);
    const size = input.readUInt32LE(i + 4);
    const end = i + 8 + size + (size % 2);
    if (end > input.length) break;
    if (fourcc === 'EXIF' || fourcc === 'XMP ') {
      removed.push(fourcc.trim());
    } else {
      parts.push(input.subarray(i, end));
    }
    i = end;
  }
  const body = Buffer.concat(parts);
  const header = Buffer.alloc(12);
  header.write('RIFF', 0, 'ascii');
  header.writeUInt32LE(body.length + 4, 4);
  header.write('WEBP', 8, 'ascii');
  return { out: Buffer.concat([header, body]), removed };
}

/**
 * Полная проверка и очистка вложения.
 * `declaredMime` — то, что заявил клиент; при расхождении с содержимым — отказ.
 */
export function sanitizeImage(
  dataUrl: string,
  declaredMime?: string,
  declaredSize?: number,
): SanitizedImage | ImageRejection {
  const decoded = decodeDataUrl(dataUrl);
  if (!decoded) {
    return { ok: false, code: 'INVALID_ATTACHMENT', message: 'Вложение должно быть data URL в base64.' };
  }

  if (decoded.buffer.length > MAX_ATTACHMENT_BYTES) {
    return { ok: false, code: 'ATTACHMENT_TOO_LARGE', message: 'Размер изображения превышает 5 МБ.' };
  }

  const actualMime = detectMime(decoded.buffer);
  if (!actualMime) {
    return {
      ok: false,
      code: 'ATTACHMENT_NOT_IMAGE',
      message: 'Содержимое файла не является изображением JPG, PNG или WebP.',
    };
  }

  const claims = [declaredMime, decoded.mime].filter(Boolean) as string[];
  const declaredHonest = claims.every((m) => m === actualMime);
  if (!declaredHonest) {
    return {
      ok: false,
      code: 'ATTACHMENT_MIME_MISMATCH',
      message: `Заявленный тип не совпадает с содержимым (${actualMime}).`,
    };
  }

  let stripped: { out: Buffer; removed: string[] };
  if (actualMime === 'image/jpeg') stripped = stripJpeg(decoded.buffer);
  else if (actualMime === 'image/png') stripped = stripPng(decoded.buffer);
  else stripped = stripWebp(decoded.buffer);

  const out = stripped.out;
  if (out.length > MAX_ATTACHMENT_BYTES) {
    return { ok: false, code: 'ATTACHMENT_TOO_LARGE', message: 'Размер изображения превышает 5 МБ.' };
  }

  const removedBytes = decoded.buffer.length - out.length;
  const sizeBytes = Math.round((typeof declaredSize === 'number' ? 0 : 0) + out.length);

  return {
    ok: true,
    mimeType: actualMime,
    dataUrl: `data:${actualMime};base64,${out.toString('base64')}`,
    sizeBytes,
    removedBytes,
    removedTags: stripped.removed,
  };
}

/**
 * Security-заголовки (замена Helmet без лишней зависимости).
 * CSP включается только в проде: в dev Vite подключает HMR-скрипты и eval.
 */
export function securityHeaders(isProduction: boolean) {
  return (
    _req: { path: string },
    res: {
      setHeader(name: string, value: string): void;
      removeHeader?(name: string): void;
    },
    next: () => void,
  ) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('X-Frame-Options', 'SAMEORIGIN');
    res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
    res.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=()');
    res.setHeader('Cross-Origin-Opener-Policy', 'same-origin');

    if (isProduction) {
      res.setHeader(
        'Content-Security-Policy',
        [
          "default-src 'self'",
          "script-src 'self'",
          // Tailwind/Chart прокидывают inline-стили
          "style-src 'self' 'unsafe-inline'",
          "img-src 'self' data: blob:",
          "font-src 'self' data:",
          "connect-src 'self' ws: wss:",
          "frame-ancestors 'self'",
          "base-uri 'self'",
          "form-action 'self'",
        ].join('; '),
      );
      res.setHeader('Strict-Transport-Security', 'max-age=31536000; includeSubDomains');
    }
    next();
  };
}
