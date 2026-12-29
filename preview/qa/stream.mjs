import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { fileURLToPath } from 'node:url';
import { get } from 'node:http';
import { createInterface } from 'node:readline';
import assert from 'node:assert/strict';

const exe = fileURLToPath(new URL('../../target/blood-lab/cartelink_probe.exe', import.meta.url));

async function probe(path) {
  const child = spawn(exe, ['--stream-probe'], {windowsHide:true, stdio:['pipe','pipe','inherit']});
  const exit = once(child,'exit');
  const lines = createInterface({input:child.stdout});
  let req;
  const timer = setTimeout(()=>{req?.destroy(Error('stream timeout'));child.kill();},10000);
  try {
    const ready = await Promise.race([once(lines,'line'),exit]);
    const address = /^PORT (\d+)$/.exec(ready[0]);
    assert.ok(address, 'probe failed to start, received ' + ready);
    const port = Number(address[1]);
    assert.ok(port > 0 && port < 65536);
    req = get({hostname:'127.0.0.1',port,path,agent:false});
    const [response] = await once(req,'response');
    const status = response.statusCode;
    if(path === '/probe') {
      assert.equal(status,200);
      assert.match(response.headers['content-type'],/^text\/event-stream/);
      response.setEncoding('utf8');
      let body = '', released = false;
      for await (const chunk of response) {
        body += chunk;
        if(!released && body.includes('\n\n')) {
          assert.equal(body,'data: зв’язок\n\n');
          child.stdin.end('OK');
          released = true;
        }
      }
      assert.equal(released,true);
      assert.equal(body,'data: зв’язок\n\ndata: [DONE]\n\n');
    } else {
      assert.equal(status,404);
      for await(const chunk of response) assert.equal(chunk.length,0);
    }
    const [code] = await exit;
    assert.equal(code,0);
    console.log('127.0.0.1 '+path+' '+status+(status === 200?' — UTF-8 SSE, receipt before final event':' — no payload'));
  } finally {
    clearTimeout(timer);
    lines.close();
    req?.destroy();
    if(child.exitCode === null) child.kill();
  }
}
await probe('/probe');
await probe('/unknown');
