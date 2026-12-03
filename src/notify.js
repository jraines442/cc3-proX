'use strict';

// Email and text notifications.
//
// Every message is written to the `notifications` table first, so there is always a record.
//   - Provider "outbox" (the default): the message is only recorded. Nothing leaves the computer.
//   - Provider "webhook" (email) or "twilio" (text): the message is sent in the background,
//     and its status becomes "sent" or "failed".
// Messages never include the text of internal notes. They point the person back to CC3.

const nowIso = () => new Date().toISOString();

function configFromEnv(env = process.env) {
  return {
    email: {
      provider: env.CC3_EMAIL_PROVIDER || 'outbox', // 'outbox' or 'webhook'
      webhookUrl: env.CC3_EMAIL_WEBHOOK_URL || '',
      from: env.CC3_EMAIL_FROM || 'CC3 City Services <no-reply@example.test>',
    },
    sms: {
      provider: env.CC3_SMS_PROVIDER || 'outbox', // 'outbox' or 'twilio'
      twilioSid: env.CC3_TWILIO_SID || '',
      twilioToken: env.CC3_TWILIO_TOKEN || '',
      from: env.CC3_TWILIO_FROM || '',
    },
  };
}

// Posts JSON to a mail service of your choice (for example a relay that sends through your SMTP server).
async function sendEmail(cfg, msg) {
  if (!cfg.webhookUrl) throw new Error('CC3_EMAIL_WEBHOOK_URL is not set');
  const res = await fetch(cfg.webhookUrl, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ from: cfg.from, to: msg.recipient, subject: msg.subject, text: msg.body }),
  });
  if (!res.ok) throw new Error(`Email webhook returned ${res.status}`);
}

async function sendSms(cfg, msg) {
  if (!cfg.twilioSid || !cfg.twilioToken || !cfg.from) throw new Error('Twilio settings are incomplete');
  const res = await fetch(
    `https://api.twilio.com/2010-04-01/Accounts/${encodeURIComponent(cfg.twilioSid)}/Messages.json`,
    {
      method: 'POST',
      headers: {
        Authorization: `Basic ${Buffer.from(`${cfg.twilioSid}:${cfg.twilioToken}`).toString('base64')}`,
        'Content-Type': 'application/x-www-form-urlencoded',
      },
      body: new URLSearchParams({ To: msg.recipient, From: cfg.from, Body: msg.body }),
    },
  );
  if (!res.ok) throw new Error(`Twilio returned ${res.status}`);
}

function createNotifier(db, config = configFromEnv()) {
  const insert = db.prepare(
    `INSERT INTO notifications (user_id, ticket_id, channel, recipient, subject, body, status, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
  );
  const markSent = db.prepare("UPDATE notifications SET status = 'sent', sent_at = ? WHERE id = ?");
  const markFailed = db.prepare("UPDATE notifications SET status = 'failed', error = ? WHERE id = ?");

  async function deliver(id, channel, msg) {
    try {
      if (channel === 'email') await sendEmail(config.email, msg);
      else await sendSms(config.sms, msg);
      markSent.run(nowIso(), id);
    } catch (err) {
      markFailed.run(String(err.message).slice(0, 300), id);
    }
  }

  function enqueue(channel, { userId, ticketId, recipient, subject, body }) {
    const provider = channel === 'email' ? config.email.provider : config.sms.provider;
    const status = provider === 'outbox' ? 'logged' : 'queued';
    const id = Number(insert.run(userId, ticketId, channel, recipient, subject, body, status, nowIso()).lastInsertRowid);
    if (status === 'queued') deliver(id, channel, { recipient, subject, body });
    return id;
  }

  // Sends to a person according to their preferences. Returns the ids that were recorded.
  function notify({ userId, ticketId, subject, body, smsText }) {
    const user = db
      .prepare('SELECT email, phone, notify_email AS notifyEmail, notify_sms AS notifySms FROM users WHERE id = ?')
      .get(userId);
    if (!user) return [];
    const ids = [];
    if (user.notifyEmail) {
      ids.push(enqueue('email', { userId, ticketId, recipient: user.email, subject, body }));
    }
    if (user.notifySms && user.phone) {
      ids.push(enqueue('sms', { userId, ticketId, recipient: user.phone, subject: '', body: smsText }));
    }
    return ids;
  }

  return { notify };
}

module.exports = { createNotifier, configFromEnv };
