'use strict';

// Email and text notifications.
//
// Every message is written to the `notifications` table first, so there is always a record.
//   - Provider "outbox" (the default): the message is only recorded. Nothing leaves the computer.
//   - Provider "webhook" (email) or "twilio" (text): the message is sent in the background,
//     and its status becomes "sent" or "failed".
// Messages never include the text of internal notes. They point the person back to CC3.
// (Step 3 replaces the background send with a durable job queue.)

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
  async function deliver(id, channel, msg) {
    try {
      if (channel === 'email') await sendEmail(config.email, msg);
      else await sendSms(config.sms, msg);
      await db.run("UPDATE notifications SET status = 'sent', sent_at = ? WHERE id = ?", [nowIso(), id]);
    } catch (err) {
      await db.run("UPDATE notifications SET status = 'failed', error = ? WHERE id = ?",
        [String(err.message).slice(0, 300), id]).catch(() => {});
    }
  }

  async function enqueue(channel, { userId, ticketId, recipient, subject, body }) {
    const provider = channel === 'email' ? config.email.provider : config.sms.provider;
    const status = provider === 'outbox' ? 'logged' : 'queued';
    const row = await db.get(
      `INSERT INTO notifications (user_id, ticket_id, channel, recipient, subject, body, status, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?) RETURNING id`,
      [userId, ticketId, channel, recipient, subject, body, status, nowIso()],
    );
    if (status === 'queued') deliver(row.id, channel, { recipient, subject, body });
    return row.id;
  }

  // Sends to a person according to their preferences. Returns the ids that were recorded.
  async function notify({ userId, ticketId, subject, body, smsText }) {
    const user = await db.get(
      'SELECT email, phone, notify_email AS "notifyEmail", notify_sms AS "notifySms" FROM users WHERE id = ?',
      [userId],
    );
    if (!user) return [];
    const ids = [];
    if (user.notifyEmail) {
      ids.push(await enqueue('email', { userId, ticketId, recipient: user.email, subject, body }));
    }
    if (user.notifySms && user.phone) {
      ids.push(await enqueue('sms', { userId, ticketId, recipient: user.phone, subject: '', body: smsText }));
    }
    return ids;
  }

  return { notify };
}

module.exports = { createNotifier, configFromEnv };
