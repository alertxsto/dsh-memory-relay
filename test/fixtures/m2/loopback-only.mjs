// Test process preload, not a deployment sandbox. Neutralize Node TCP/UDP
// client egress from incidental Web plugins; the fake adapter uses no I/O.
import net from 'node:net';
import dgram from 'node:dgram';
import { resolve, sep } from 'node:path';

const scratch = process.env.DSH_MEMORY_M2_SCRATCH;
if (!scratch) throw new Error('M2 network guard must run only in a scratch process');
const connect = net.Socket.prototype.connect;
net.Socket.prototype.connect = function (...args) {
  // Node's net.connect passes the normalized internal [options, callback] tuple.
  const input = Array.isArray(args[0]) ? args[0][0] : args[0];
  const path = typeof input === 'string' && !/^\d+$/.test(input) ? input : input?.path;
  const host = typeof input === 'object' ? input?.host : typeof args[1] === 'string' ? args[1] : undefined;
  if (path ? !resolve(path).startsWith(scratch + sep) : ![undefined, '127.0.0.1', '::1', 'localhost'].includes(host)) {
    throw new Error('M2 fixture rejected a non-loopback connection');
  }
  return Reflect.apply(connect, this, args);
};
for (const method of ['connect', 'send']) {
  dgram.Socket.prototype[method] = () => { throw new Error('M2 fixture rejected UDP egress'); };
}
