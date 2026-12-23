import assert from 'node:assert/strict';
import { PassThrough } from 'node:stream';
import test from 'node:test';
import { McpStdioServer } from '../src/mcp/protocol.ts';

async function exchange(server: McpStdioServer, input: string[]): Promise<Array<Record<string, unknown>>> {
  const stdin = new PassThrough();
  const stdout = new PassThrough();
  const drained = new Promise<void>((resolve) => server.listen(stdin, stdout, resolve));
  stdin.end(input.map((line) => `${line}\n`).join(''));
  await drained;
  return String(stdout.read() ?? '').trim().split('\n').map((line) => JSON.parse(line));
}

test('valid JSON that is not a request gets an error and the server keeps serving', async () => {
  const server = new McpStdioServer({ name: 'test', version: '1' });
  const replies = await exchange(server, ['null', '42', '"text"', '[]', '{"jsonrpc":"2.0","id":7,"method":"ping"}']);
  const invalid = replies.filter((reply) => reply.error);
  assert.equal(invalid.length, 4);
  for (const reply of invalid) {
    assert.equal(reply.id, null);
    assert.equal((reply.error as { code: number }).code, -32600);
  }
  assert.deepEqual(replies.find((reply) => reply.id === 7), { jsonrpc: '2.0', id: 7, result: {} });
});

test('a failing resource returns an internal error instead of ending the process', async () => {
  const server = new McpStdioServer({ name: 'test', version: '1' });
  server.registerResource({ uri: 'ui://broken', name: 'Broken', mimeType: 'text/html' }, () => {
    throw new Error('cannot render');
  });
  const replies = await exchange(server, [
    '{"jsonrpc":"2.0","id":1,"method":"resources/read","params":{"uri":"ui://broken"}}',
    '{"jsonrpc":"2.0","id":2,"method":"ping"}',
  ]);
  assert.deepEqual(replies.find((reply) => reply.id === 1)?.error, { code: -32603, message: 'cannot render' });
  assert.ok(replies.find((reply) => reply.id === 2)?.result);
});
