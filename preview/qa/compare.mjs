// Compare the unmodified Rust function from src/routing.rs at 7e51465 with the native Blood probe.
// All inputs are generated locally. No settings, network, or account data are involved.
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';
import assert from 'node:assert/strict';

const root = fileURLToPath(new URL('../../', import.meta.url));
const dir = join(root, 'target', 'blood-lab');
mkdirSync(dir, {recursive: true});
function run(file, args, input = '') {
  const r = spawnSync(file, args, {cwd: dir, input, encoding: 'utf8', windowsHide: true, maxBuffer: 8 << 20});
  if (r.error) throw r.error;
  assert.equal(r.status, 0, file + ' failed\n' + r.stderr);
  return r.stdout.replaceAll('\r\n', '\n');
}

const src = readFileSync(join(root, 'preview', 'qa', 'wildcard-v3.txt'), 'utf8');
const rust = src.match(/^pub fn wildcard_match\(pattern: &str, name: &str\) -> bool \{[\s\S]*?^\}/m)?.[0];
assert.ok(rust, 'Inspect src/routing.rs for a changed signature before comparing.');
const wrapper = String.raw`
use std::io::{self, Read, Write};
fn main() {
    let mut buffer = String::new();
    io::stdin().read_to_string(&mut buffer).unwrap();
    let mut output = io::BufWriter::new(io::stdout().lock());
    for line in buffer.lines() {
        let (p, value) = line.split_once('\t').unwrap();
        writeln!(output, "{}", u8::from(wildcard_match(p, value))).unwrap();
    }
}
`;
writeFileSync(join(dir, 'reference.rs'), rust + '\n' + wrapper);
run('rustc', ['--edition=2024', '-O', 'reference.rs', '-o', 'reference.exe']);
const alphabet = ['a', 'b', '*', '/', 'ї'];
function words(depth) {
  if (!depth) return [''];
  const shorter = words(depth - 1);
  return ['', ...alphabet.flatMap(c => shorter.map(s => c + s))];
}
const rows = [];
const names = words(3);
for (const pattern of words(4)) for (const name of names) rows.push(pattern + '\t' + name);
rows.push('openrouter/*\topenrouter/meta/llama', 'a*bc\tab', 'ab*ba\taba', 'mini\tgemini-2.5-flash',
  '*-mini\tgpt-5-mini', 'gpt-5*\tgpt-5', 'x*ї*🟠\tx14ї🟠', 'a'.repeat(512) + '*\t' + 'a'.repeat(512),
  '*a*b*c*\txaxbxcz', '***a**b*\tab', 'мій/*/чат\tмій/🟠/чат', 'a*ab*bc\taabc');
const input = rows.join('\n') + '\n';
assert.ok(Buffer.byteLength(input) < 8 * 1024 * 1024);
const reference = run(join(dir, 'reference.exe'), [], input).trimEnd().split('\n');
const candidate = run(join(dir, 'cartelink_probe.exe'), ['--vectors'], input).trimEnd().split('\n');
assert.equal(reference.length, rows.length);
assert.equal(candidate.length, rows.length);
let mismatch = 0;
for (let i = 0; i < rows.length; i++) {
  if (reference[i] !== candidate[i]) {
    if (mismatch < 5) console.error({row: rows[i], rust: reference[i], blood: candidate[i]});
    mismatch++;
  }
}
console.log('wildcard_match — ' + rows.length + ' cases, ' + mismatch + ' differences');
assert.equal(mismatch, 0);
