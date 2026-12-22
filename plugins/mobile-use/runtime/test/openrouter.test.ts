import assert from 'node:assert/strict';
import test from 'node:test';
import { probeSkyDiveModel } from '../src/skydive/providers.ts';
import { mergeSkyDiveConfig, sanitizeSkyDiveConfig } from '../src/skydive/types.ts';
import { decodePng } from '../src/utils/png.ts';

test('OpenRouter sends a vision request to the official endpoint and parses the tap', async () => {
  const previous = sanitizeSkyDiveConfig({ apiKey: 'old-fixture' });
  const config = mergeSkyDiveConfig(previous, { provider: 'openrouter' });
  assert.equal(config.apiKey, undefined);
  assert.equal(config.model, 'openai/gpt-6.1-terra');
  const chosen = { ...config, apiKey: 'fixture', baseUrl: 'https://example.com' };
  const result = await probeSkyDiveModel(chosen, async (url, init) => {
    assert.equal(url, 'https://openrouter.ai/api/v1/chat/completions');
    assert.equal(init?.redirect, 'error');
    assert.equal(new Headers(init?.headers).get('authorization'), 'Bearer fixture');
    const body = JSON.parse(String(init?.body));
    assert.equal(body.model, chosen.model);
    assert.equal(body.response_format.type, 'json_object');
    assert.ok(!('temperature' in body));
    assert.equal('thinking' in body, false);
    const image = body.messages[1].content[1];
    assert.equal(image.type, 'image_url');
    assert.match(image.image_url.url, /^data:image\/png;base64,/);
    const { data } = decodePng(Buffer.from(image.image_url.url.split(',')[1], 'base64'));
    const x = data[0] === 255 ? 0.25 : 0.75;
    const content = JSON.stringify({ actions: [{ type: 'tap', x, y: 0.5 }] });
    return Response.json({ choices: [{ message: { content } }] });
  });
  assert.equal(result.check, 'image_action');
});

test('OpenRouter rejects non-vision responses and surfaces sanitized provider errors', async () => {
  const config = sanitizeSkyDiveConfig({ provider: 'openrouter', apiKey: 'fixture' });
  await assert.rejects(probeSkyDiveModel(config, async () =>
    Response.json({ error: { message: 'private' } }, { status: 402 })),
    { message: 'OpenRouter HTTP 402 Insufficient OpenRouter credits.' });
  await assert.rejects(probeSkyDiveModel(config, async () =>
    Response.json({ choices: [{ error: { message: 'private' } }] })), /no usable response/);
  for (const model of ['missing-provider', 'google/gemini-live-duplex-1', 'openai/gpt-live-1.2', 'openai/gpt-6.1-terra:batch']) {
    await assert.rejects(probeSkyDiveModel({ ...config, model },
      async () => { throw new Error('Unexpected network request'); }), /provider\/model/);
  }
});
