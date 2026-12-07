/**
 * Схемы запросов (zod) — Этап 4, строгая валидация входных данных.
 *
 * Все POST/PATCH-маршруты принимают только известные поля известных типов.
 * Неизвестные поля отбрасываются, неверные типы/длины → 400 с перечнем
 * проблем, а не 500 и не «тихая» запись мусора в стор.
 */
import { z } from 'zod';
import type express from 'express';

const symbol = z.string().trim().min(3).max(16);
const clientId = z.string().trim().min(6).max(80);

export const authSessionSchema = z.object({
  displayName: z.string().trim().max(80).optional(),
  contact: z.string().trim().max(120).optional(),
  consent152Fz: z.boolean().optional(),
  acceptEduMode: z.boolean().optional(),
});

/**
 * Вход руководителя (Приложение №2). Два варианта тела:
 *  • { login, password, totp? } — реальный вход на VPS (scrypt + TOTP);
 *  • { managerCode } — демо-стенд вне прода.
 * Разделение на union, чтобы клиент не мог «подмешать» лишние поля.
 */
export const managerSessionSchema = z.union([
  z.object({
    login: z.string().trim().min(1).max(64),
    password: z.string().min(8).max(200),
    totp: z
      .string()
      .trim()
      .regex(/^\d{6}$/, 'Код подтверждения — 6 цифр')
      .optional(),
  }),
  z.object({
    managerCode: z.string().min(1).max(128),
  }),
]);

/**
 * Регистрация по инвайту (v3.17): код + свой логин и пароль.
 * Согласие 152-ФЗ и понимание учебного режима — обязательные `true`.
 */
export const registerSchema = z.object({
  inviteCode: z.string().trim().min(4).max(32),
  login: z
    .string()
    .trim()
    .min(3, 'Логин от 3 символов')
    .max(32)
    .regex(/^[a-zA-Z0-9._-]+$/, 'Логин: латиница, цифры, точка, дефис, подчёркивание'),
  password: z.string().min(10, 'Пароль от 10 символов').max(200),
  displayName: z.string().trim().max(80).optional(),
  contact: z.string().trim().max(120).optional(),
  consent152Fz: z.literal(true),
  acceptEduMode: z.literal(true),
});

/** Вход по логину и паролю. */
export const loginSchema = z.object({
  login: z.string().trim().min(3).max(32),
  password: z.string().min(1).max(200),
});

/** Удаление аккаунта: пароль + явное подтверждение словом. */
export const deleteAccountSchema = z.object({
  password: z.string().min(1).max(200),
  confirm: z.literal('УДАЛИТЬ', { message: 'Подтверждение: введите слово УДАЛИТЬ' }),
});

/** Выдача инвайтов руководителем. */
export const invitesSchema = z.object({
  count: z.number().int().min(1).max(50).optional(),
  note: z.string().trim().max(120).optional(),
  days: z.number().int().min(0).max(365).optional(),
});

/**
 * Подписка Web Push (v3.19).
 *
 * Endpoint и ключи проверяются ещё и в PushService (https, известный хост,
 * base64url) — zod отвечает за форму запроса, сервис за безопасность адреса.
 */
export const pushSubscribeSchema = z.object({
  endpoint: z.string().trim().min(10).max(1000),
  keys: z.object({
    p256dh: z.string().trim().min(80).max(200),
    auth: z.string().trim().min(16).max(64),
  }),
  userAgent: z.string().trim().max(200).optional(),
  topics: z
    .object({
      chat: z.boolean().optional(),
      security: z.boolean().optional(),
      system: z.boolean().optional(),
    })
    .optional(),
});

export const pushUnsubscribeSchema = z.object({
  endpoint: z.string().trim().min(10).max(1000),
});

/** Регистрация FCM-токена из APK (v3.22). */
export const fcmRegisterSchema = z.object({
  token: z.string().trim().min(80).max(4096),
  platform: z.string().trim().max(32).optional(),
  deviceName: z.string().trim().max(100).optional(),
});

export const fcmUnregisterSchema = z.object({
  token: z.string().trim().min(80).max(4096),
});

/** Тестовое уведомление: тело пустое, всё содержимое формирует сервер. */
export const pushTestSchema = z.object({}).strip();

/** Клиентская телеметрия: только текст ошибки, без персональных данных. */
export const clientErrorSchema = z.object({
  message: z.string().trim().min(1).max(500),
  stack: z.string().max(4000).optional(),
  url: z.string().max(300).optional(),
  ua: z.string().max(300).optional(),
  ts: z.number().optional(),
});

/** Обмен refresh-токена (Этап 4): opaque base64url, 43 символа. */
export const refreshTokenSchema = z.object({
  refreshToken: z.string().trim().min(20).max(200),
});

export const corridorQuoteSchema = z.object({
  symbol,
  durationSec: z.number().int().positive().max(24 * 3600),
});

export const createForecastSchema = z.object({
  clientRequestId: clientId,
  symbol,
  direction: z.enum(['HIGHER', 'LOWER', 'CORRIDOR']),
  durationSec: z.number().int().positive().max(24 * 3600),
  stake: z.number().finite().min(0.01).max(1_000_000),
  quoteId: z.string().trim().max(64).optional(),
  // Дневник прогнозов: необязательный тег причины входа и заметка
  tag: z.enum(['SIGNAL', 'TREND', 'LEVEL', 'RANGE', 'TEST']).nullish(),
  note: z.string().trim().max(140).nullish(),
});

/** Короткая заметка после расчёта; пустая строка очищает её. */
export const forecastReflectionSchema = z.object({
  reflection: z.string().trim().max(240),
});

export const chatAttachmentSchema = z.object({
  id: z.string().trim().max(64).optional(),
  mimeType: z.enum(['image/jpeg', 'image/png', 'image/webp']),
  sizeBytes: z.number().int().nonnegative().max(50 * 1024 * 1024).optional(),
  dataUrl: z.string().min(32).max(12 * 1024 * 1024),
  exifStripped: z.boolean().optional(),
});

export const chatMessageSchema = z
  .object({
    bodyText: z.string().max(2000).optional(),
    clientMsgId: z.string().trim().max(80).optional(),
    attachment: chatAttachmentSchema.nullish(),
  })
  .refine((v) => Boolean(v.bodyText?.trim()) || Boolean(v.attachment), {
    message: 'Нужен текст сообщения или вложение',
    path: ['bodyText'],
  });

export const chatReadSchema = z.object({
  threadUserId: z.string().trim().max(80).optional(),
});

export const managerStatusSchema = z.object({
  status: z.enum(['ACTIVE', 'BLOCKED']),
  reason: z.string().trim().min(3, 'Причина обязательна (минимум 3 символа)').max(500),
});

export const managerChatReplySchema = z.object({
  bodyText: z.string().trim().min(1).max(2000),
});

export const managerBalanceAdjustmentSchema = z.object({
  action: z.enum(['ADD', 'REMOVE']),
  amount: z.number().finite().positive().max(1_000_000_000).refine((value) => Math.abs(value * 100 - Math.round(value * 100)) < 1e-8, {
    message: 'Сумма должна быть указана максимум с двумя знаками после запятой',
  }),
  reason: z.string().trim().min(3, 'Укажите причину (минимум 3 символа)').max(300),
  requestId: z.string().uuid(),
});

export const systemModeSchema = z.object({
  feedMode: z.enum(['LIVE_FREE', 'DEMO_SIM']).optional(),
  mode: z.enum(['LIVE_FREE', 'DEMO_SIM']).optional(),
  forceStale: z.boolean().optional(),
  forceClosed: z.boolean().optional(),
});

export const resetBalanceSchema = z.object({
  confirm: z.boolean().optional(),
});

/** Middleware: валидирует тело и подменяет его очищенным значением. */
export function validateBody<T extends z.ZodTypeAny>(schema: T): express.RequestHandler {
  return (req, res, next) => {
    const parsed = schema.safeParse(req.body ?? {});
    if (!parsed.success) {
      res.status(400).json({
        error: 'INVALID_PAYLOAD',
        message: 'Некорректные данные запроса.',
        issues: parsed.error.issues.slice(0, 8).map((issue) => ({
          path: issue.path.join('.') || '(body)',
          message: issue.message,
        })),
      });
      return;
    }
    req.body = parsed.data as Record<string, unknown>;
    next();
  };
}
