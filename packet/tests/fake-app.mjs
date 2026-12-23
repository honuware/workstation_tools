// Stands in for the creator app in app-kit.test.mts: answers the same commands on its input with a one-page "app"
// (a button, a field and a notice), and draws its picture as a small PNG whose colour is what it shows.
import { createInterface } from 'node:readline';
import { deflateSync } from 'node:zlib';

const crcTable = Array.from({ length: 256 }, (_, n) => { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; return c >>> 0; });
const crc = (b) => { let c = 0xffffffff; for (const x of b) c = crcTable[(c ^ x) & 255] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; };
const chunk = (type, body) => {
  const out = Buffer.alloc(12 + body.length);
  out.writeUInt32BE(body.length, 0); out.write(type, 4, 'latin1'); body.copy(out, 8);
  out.writeUInt32BE(crc(out.subarray(4, 8 + body.length)), 8 + body.length);
  return out;
};
function png(width, height, [r, g, b]) {
  const head = Buffer.alloc(13);
  head.writeUInt32BE(width, 0); head.writeUInt32BE(height, 4); head[8] = 8; head[9] = 2;
  const row = Buffer.concat([Buffer.from([0]), Buffer.from(Array.from({ length: width }, () => [r, g, b]).flat())]);
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', head), chunk('IDAT', deflateSync(Buffer.concat(Array.from({ length: height }, () => row)))), chunk('IEND', Buffer.alloc(0))]);
}

let title = 'Morning class';
let notice = '';
const controls = () => [{ role: 'button', name: 'Rename', text: 'Rename', enabled: true }, { role: 'field', name: 'Title', text: title, enabled: true }];
console.log('A line the app prints that is no answer');
createInterface({ input: process.stdin }).on('line', (line) => {
  const c = JSON.parse(line);
  const answer = (more) => console.log(JSON.stringify({ id: c.id, ok: true, ...more }));
  const refuse = (error) => console.log(JSON.stringify({ id: c.id, ok: false, error }));
  if (c.do === 'look') answer({ text: `Sessions\n${title}\n${notice}`, controls: controls() });
  else if (c.do === 'picture') answer({ png: png(64, 40, notice ? [30, 160, 90] : [40, 90, 200]).toString('base64') });
  else if (c.do === 'type' && c.name === 'Title') { title = c.text; answer(); }
  else if (c.do === 'click' && c.name === 'Rename') { answer(); setTimeout(() => { notice = `Renamed to ${title}`; }, 300); }
  else if (c.do === 'click' && c.name === 'Crash') { process.stderr.write('it fell over\n'); process.exit(7); }
  else if (c.do === 'click' && c.name === 'Silence') { /* never answers */ }
  else if (c.do === 'quit') process.exit(0);
  else refuse(`Nothing is called "${c.name ?? c.do}". There is: Rename, Title`);
});
