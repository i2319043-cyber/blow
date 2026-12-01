/**
 * Мини-сервер Redis для тестов (v3.26).
 *
 * Зачем свой, а не Docker: в песочнице нет ни Docker, ни Redis, а проверять
 * надо именно наш RESP-код — сериализацию команд, разбор ответов и режим
 * подписки. Сервер реализует ровно те команды, которые использует приложение
 * (PING/AUTH/SELECT/INCR/PEXPIRE/PTTL/DEL/SUBSCRIBE/PUBLISH), и раздаёт
 * сообщения подписчикам как настоящий Redis — массивом `message`.
 *
 * Это не замена проверке на реальном Redis (она живёт в tests/redis и идёт в CI),
 * а способ поймать ошибки протокола локально.
 */
import net from 'node:net';

interface Parsed {
  args: string[];
  next: number;
}

function parseCommand(buf: Buffer, offset: number): Parsed | null {
  if (offset >= buf.length) return null;
  if (buf[offset] !== 42 /* '*' */) return null;
  const headerEnd = buf.indexOf('\r\n', offset);
  if (headerEnd === -1) return null;
  const count = Number(buf.subarray(offset + 1, headerEnd).toString('utf-8'));
  let cursor = headerEnd + 2;
  const args: string[] = [];
  for (let i = 0; i < count; i += 1) {
    if (cursor >= buf.length) return null;
    const lineEnd = buf.indexOf('\r\n', cursor);
    if (lineEnd === -1) return null;
    const len = Number(buf.subarray(cursor + 1, lineEnd).toString('utf-8'));
    const start = lineEnd + 2;
    if (buf.length < start + len + 2) return null;
    args.push(buf.subarray(start, start + len).toString('utf-8'));
    cursor = start + len + 2;
  }
  return { args, next: cursor };
}

const bulk = (value: string) => `$${Buffer.byteLength(value)}\r\n${value}\r\n`;
const array = (items: string[]) => `*${items.length}\r\n${items.map(bulk).join('')}`;

export interface FakeRedis {
  url: string;
  port: number;
  /** Сколько раз вызывали PUBLISH (проверка «шина действительно публикует»). */
  published: number;
  /** Сколько подписок было оформлено за время жизни сервера. */
  subscriptions: number;
  close(): Promise<void>;
}

export async function startFakeRedis(): Promise<FakeRedis> {
  const sockets = new Map<net.Socket, Set<string>>();
  const store = new Map<string, number>();
  let published = 0;
  let subscriptions = 0;

  const server = net.createServer((socket) => {
    sockets.set(socket, new Set());
    let buffer = Buffer.alloc(0);

    socket.on('data', (chunk) => {
      buffer = Buffer.concat([buffer, chunk]);
      for (;;) {
        const parsed = parseCommand(buffer, 0);
        if (!parsed) return;
        buffer = buffer.subarray(parsed.next);
        const [name, ...args] = parsed.args;
        const command = (name || '').toUpperCase();

        switch (command) {
          case 'PING':
            socket.write('+PONG\r\n');
            break;
          case 'AUTH':
          case 'SELECT':
            socket.write('+OK\r\n');
            break;
          case 'INCR': {
            const value = (store.get(args[0]) ?? 0) + 1;
            store.set(args[0], value);
            socket.write(`:${value}\r\n`);
            break;
          }
          case 'PEXPIRE':
            socket.write(store.has(args[0]) ? ':1\r\n' : ':0\r\n');
            break;
          case 'PTTL':
            socket.write(store.has(args[0]) ? ':-1\r\n' : ':-2\r\n');
            break;
          case 'DEL': {
            const removed = store.delete(args[0]) ? 1 : 0;
            socket.write(`:${removed}\r\n`);
            break;
          }
          case 'SUBSCRIBE': {
            const channels = sockets.get(socket);
            channels?.add(args[0]);
            subscriptions += 1;
            socket.write(array(['subscribe', args[0], String(channels?.size ?? 1)]));
            break;
          }
          case 'PUBLISH': {
            published += 1;
            const [channel, message] = args;
            let delivered = 0;
            for (const [target, channels] of sockets) {
              if (!channels.has(channel)) continue;
              target.write(array(['message', channel, message]));
              delivered += 1;
            }
            socket.write(`:${delivered}\r\n`);
            break;
          }
          default:
            socket.write(`-ERR unknown command '${command}'\r\n`);
        }
      }
    });

    socket.on('close', () => sockets.delete(socket));
    socket.on('error', () => sockets.delete(socket));
  });

  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  const port = typeof address === 'object' && address ? address.port : 0;

  return {
    url: `redis://127.0.0.1:${port}`,
    port,
    get published() {
      return published;
    },
    get subscriptions() {
      return subscriptions;
    },
    close: async () => {
      for (const socket of sockets.keys()) socket.destroy();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    },
  };
}
