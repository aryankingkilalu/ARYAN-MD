'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { getSelfRecipients, sendSessionMessages } = require('../utils/sessionDelivery');

test('prefers account LID, then PN, and strips device suffixes', async () => {
  const sock = {
    user: { id: '254700000000:8@s.whatsapp.net', lid: '123456789@lid' },
    signalRepository: { lidMapping: { getLIDForPN: async () => '123456789@lid' } }
  };
  assert.deepEqual(await getSelfRecipients(sock), [
    '123456789@lid',
    '254700000000@s.whatsapp.net'
  ]);
});

test('sends the plain session ID, then one image message with links in its caption', async () => {
  const sent = [];
  const sock = {
    user: { id: '254700000000:8@s.whatsapp.net', lid: '123456789@lid' },
    sendMessage: async (jid, content, options) => {
      sent.push({ jid, content, options });
      return { key: { id: `msg-${sent.length}` } };
    }
  };
  const result = await sendSessionMessages(sock, 'TEDDY-XMD~abcdefgh', 'Developer and project links');
  assert.equal(result.deliveredTo, '123456789@lid');
  assert.equal(sent.length, 2);
  assert.equal(sent[0].content.text, 'TEDDY-XMD~abcdefgh');
  assert.equal(sent[1].content.image.url, 'https://files.teddytech.store/f/3dff61ed-4b51-4725-b8e3-1eaa92b594fb.png');
  assert.equal(sent[1].content.caption, 'Developer and project links');
  assert.equal(sent[1].content.contextInfo.isForwarded, true);
  assert.equal(sent[1].content.contextInfo.forwardingScore, 999);
  assert.equal(sent[1].content.contextInfo.forwardedNewsletterMessageInfo.newsletterJid, '120363421104812135@newsletter');
  assert.deepEqual(sent.map(item => item.options), [{ waitForAck: true }, { waitForAck: true }]);
  assert.ok(sent.every(item => item.jid === '123456789@lid'));
});

test('falls back to phone JID if LID delivery fails', async () => {
  const sent = [];
  const sock = {
    user: { id: '254700000000:8@s.whatsapp.net', lid: '123456789@lid' },
    sendMessage: async (jid, content) => {
      sent.push(jid);
      if (jid.endsWith('@lid')) throw new Error('LID unavailable');
      return {};
    }
  };
  const result = await sendSessionMessages(sock, 'TEDDY-XMD~abcdefgh', 'links');
  assert.equal(result.deliveredTo, '254700000000@s.whatsapp.net');
  assert.deepEqual(sent, [
    '123456789@lid',
    '254700000000@s.whatsapp.net',
    '254700000000@s.whatsapp.net'
  ]);
});
