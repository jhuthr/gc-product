import { createConnection } from 'net';

/**
 * The WebSockets a deployment's backend holds open: one Redis channel
 * `<REDIS_NS>specific.<id>` each. Counted on the server because a browser
 * spec cannot see a shared worker's socket.
 */
export function socketCount(namespace: string): Promise<number> {
  const pattern = `${namespace}specific.*`;
  return new Promise((resolve, reject) => {
    const connection = createConnection(
      { host: process.env.REDIS_HOST ?? 'localhost', port: Number(process.env.REDIS_PORT ?? 6379) },
      () => connection.write(`*3\r\n$6\r\nPUBSUB\r\n$8\r\nCHANNELS\r\n$${pattern.length}\r\n${pattern}\r\n`),
    );
    connection.once('data', (reply) => {
      connection.end();
      const length = /^\*(\d+)\r\n/.exec(reply.toString());
      if (length) resolve(Number(length[1]));
      else reject(new Error(`Unexpected reply from Redis: ${reply.toString().slice(0, 80)}`));
    });
    connection.once('error', reject);
  });
}
