/**
 * Инвайт-коды (v3.17): как пускаем пользователей на учебный узел.
 *
 * Почему инвайты, а не email/телефон: для учебной группы не нужен ни почтовый,
 * ни SMS-провайдер (и связанные расходы/152-ФЗ), а руководитель видит, кому
 * выдан доступ. Логин и пароль пользователь выбирает сам — инвайт лишь
 * подтверждает, что он «из списка».
 *
 * Всё в этом файле — чистые функции (генерация, нормализация, проверка
 * пригодности), поэтому поведение покрыто юнит-тестами без сервера.
 */
import { randomInt } from 'node:crypto';

/**
 * Алфавит без похожих символов (0/O, 1/I/L): коды диктуют голосом и вводят
 * с телефона, ошибка «ноль или буква О» не должна стоить нового инвайта.
 */
export const INVITE_ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
export const INVITE_GROUP = 4;
export const INVITE_GROUPS = 2;
const INVITE_PREFIX = 'OPC';

export interface InviteRecord {
  /** Нормализованный код в формате OPC-XXXX-XXXX */
  code: string;
  note: string;
  createdAt: number;
  createdBy: string;
  /** 0 — бессрочный */
  expiresAt: number;
  maxUses: number;
  uses: number;
  usedBy: string[];
  usedAt: number | null;
  revokedAt: number | null;
  revokedBy: string | null;
}

export type InviteRejectReason = 'NOT_FOUND' | 'REVOKED' | 'EXPIRED' | 'EXHAUSTED';

export interface InviteCheck {
  ok: boolean;
  reason?: InviteRejectReason;
}

/** Генерация кода вида OPC-7K3M-9XQ2. */
export function generateInviteCode(): string {
  const groups: string[] = [];
  for (let g = 0; g < INVITE_GROUPS; g += 1) {
    let group = '';
    for (let i = 0; i < INVITE_GROUP; i += 1) {
      group += INVITE_ALPHABET[randomInt(INVITE_ALPHABET.length)];
    }
    groups.push(group);
  }
  return `${INVITE_PREFIX}-${groups.join('-')}`;
}

/**
 * Приведение введённого кода к каноническому виду: пользователь может ввести
 * строчными, с пробелами или без дефисов. Похожие символы исправляются
 * (O→0 нельзя, у нас 0 нет; I/L→1 нельзя, у нас 1 нет), поэтому просто
 * отбрасываем всё лишнее и переводим в верхний регистр.
 */
export function normalizeInviteCode(input: string): string {
  const cleaned = input
    .toUpperCase()
    .replace(/[^A-Z0-9]/g, '')
    .replace(/^OPC/, '');
  if (cleaned.length !== INVITE_GROUP * INVITE_GROUPS) return '';
  const groups = cleaned.match(new RegExp(`.{${INVITE_GROUP}}`, 'g')) ?? [];
  return `${INVITE_PREFIX}-${groups.join('-')}`;
}

/** Проверка кода на валидность формата (до поиска в хранилище). */
export function isValidInviteFormat(input: string): boolean {
  return normalizeInviteCode(input) !== '';
}

/** Пригоден ли инвайт к использованию сейчас. */
export function checkInvite(invite: InviteRecord | null | undefined, now: number = Date.now()): InviteCheck {
  if (!invite) return { ok: false, reason: 'NOT_FOUND' };
  if (invite.revokedAt) return { ok: false, reason: 'REVOKED' };
  if (invite.expiresAt > 0 && invite.expiresAt <= now) return { ok: false, reason: 'EXPIRED' };
  if (invite.uses >= invite.maxUses) return { ok: false, reason: 'EXHAUSTED' };
  return { ok: true };
}

/** Человекочитаемая причина отказа (без подсказок, какой именно код существует). */
/**
 * Состояние инвайта для интерфейса руководителя (v3.19, Приложение №2).
 * Порядок проверок важен: отозванный код не должен выглядеть «использованным»
 * или «просроченным», иначе руководитель не поймёт, что произошло.
 */
export type InviteStatus = 'ACTIVE' | 'USED' | 'EXPIRED' | 'REVOKED';

export function inviteStatus(invite: InviteRecord, now = Date.now()): InviteStatus {
  if (invite.revokedAt) return 'REVOKED';
  if (invite.expiresAt > 0 && now > invite.expiresAt) return 'EXPIRED';
  if (invite.uses >= invite.maxUses) return 'USED';
  return 'ACTIVE';
}

export function describeInviteReject(reason: InviteRejectReason | undefined): string {
  switch (reason) {
    case 'REVOKED':
      return 'Инвайт отозван руководителем.';
    case 'EXPIRED':
      return 'Срок действия инвайта истёк — попросите новый.';
    case 'EXHAUSTED':
      return 'Инвайт уже использован — попросите новый.';
    default:
      return 'Инвайт не найден: проверьте код.';
  }
}

/** Дедлайн по числу дней (0 — бессрочно). */
export function inviteExpiry(now: number, days: number): number {
  return days > 0 ? now + days * 24 * 60 * 60 * 1000 : 0;
}

/** Ограничение на размер партии при создании инвайтов (защита от опечатки). */
export const MAX_INVITES_PER_REQUEST = 50;
