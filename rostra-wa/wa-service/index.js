require("dotenv").config();
const fs = require("fs");
const path = require("path");
const { createHash, timingSafeEqual } = require("crypto");

const express = require("express");
const makeWASocket = require("@whiskeysockets/baileys").default;
const {
  useMultiFileAuthState,
  fetchLatestBaileysVersion,
  DisconnectReason,
  downloadMediaMessage,
  Browsers,
} = require("@whiskeysockets/baileys");
const pino = require("pino");

const app = express();

const sessions = new Map();
// Pending on-demand fetchMessageHistory() requests, keyed by peerDataRequestSessionId
const pendingHistoryRequests = new Map();
// In-memory media cache: key = `${userId}:${messageId}`, value = { buffer, mimeType, createdAt }
const mediaCache = new Map();

// Evict media older than 1 hour every 30 min
setInterval(() => {
  const cutoff = Date.now() - 60 * 60 * 1000;
  for (const [key, entry] of mediaCache.entries()) {
    if (entry.createdAt < cutoff) mediaCache.delete(key);
  }
}, 30 * 60 * 1000);

const NEXT_APP_URL = process.env.NEXT_APP_URL || "http://localhost:3000";
const WEBHOOK_SECRET = process.env.WEBHOOK_SECRET || "";
const PORT = process.env.PORT || 3800;

if (!WEBHOOK_SECRET) {
  console.error(
    "[wa-service] WEBHOOK_SECRET is not set — all API requests are refused and the app will reject every forwarded message with 403. " +
      "Set it in wa-service/.env to the same value as the app's WEBHOOK_SECRET.",
  );
}

// ── API access ───────────────────────────────────────────────────────────────
// The service can read and send WhatsApp messages for every user and is reachable from
// the internet, so everything except /health requires the secret shared with the app.
app.get("/health", (req, res) => {
  res.json({ status: "ok" });
});

const sha256 = (value) => createHash("sha256").update(value).digest();
app.use((req, res, next) => {
  if (!WEBHOOK_SECRET) {
    return res.status(503).json({ error: "WEBHOOK_SECRET is not set on the WA service" });
  }
  // Hashing first gives timingSafeEqual the equal lengths it needs
  if (!timingSafeEqual(sha256(req.get("x-webhook-secret") ?? ""), sha256(WEBHOOK_SECRET))) {
    return res.status(401).json({ error: "Unauthorized" });
  }
  next();
});
app.use(express.json());

// userId becomes a directory name under auth/, which /connect and /pair delete
app.param("userId", (req, res, next, userId) => {
  if (!/^[0-9a-f-]{36}$/i.test(userId)) {
    return res.status(400).json({ error: "userId tidak valid" });
  }
  next();
});

// History import on first link: only chats active within the window, capped per chat.
const HISTORY_WINDOW_DAYS = Number(process.env.HISTORY_WINDOW_DAYS || 90);
const HISTORY_PER_CHAT_LIMIT = Number(process.env.HISTORY_PER_CHAT_LIMIT || 500);
// Rows per POST to /api/webhook/whatsapp/history — keeps request bodies small.
const HISTORY_FORWARD_CHUNK = 200;
const CACHED_HISTORY_MAX = 5000;

// 1:1 chats only — groups, status updates, channels and broadcast lists are not
// customer conversations and must not land in the CRM inbox.
function isPersonalChat(jid) {
  return typeof jid === "string" && (jid.endsWith("@s.whatsapp.net") || jid.endsWith("@lid"));
}

// ── Outbox: persisted retry for app callbacks ────────────────────────────────
// A forward that fails (app down, 403 while secrets mismatch, 5xx) is written to
// disk and retried every 30s, so messages that arrive while the Next app is
// unavailable are delivered late instead of lost. Duplicate deliveries are safe:
// the app dedupes on (user_id, wa_message_id).
const OUTBOX_DIR = path.join(__dirname, "outbox");
const OUTBOX_MAX_AGE_MS = 7 * 24 * 60 * 60 * 1000;
fs.mkdirSync(OUTBOX_DIR, { recursive: true });

async function postToApp(route, body) {
  const res = await fetch(`${NEXT_APP_URL}${route}`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "x-webhook-secret": WEBHOOK_SECRET,
    },
    body: JSON.stringify(body),
  });
  return res.status;
}

// 4xx other than auth/timeout/rate-limit means the payload itself is bad — retrying won't help.
function isPermanentFailure(status) {
  return status >= 400 && status < 500 && ![401, 403, 408, 429].includes(status);
}

function enqueue(route, body, label) {
  const name = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}.json`;
  fs.writeFileSync(
    path.join(OUTBOX_DIR, name),
    JSON.stringify({ route, body, label, createdAt: Date.now(), attempts: 0 })
  );
}

async function deliver(route, body, label) {
  try {
    const status = await postToApp(route, body);
    if (status < 300) {
      console.log(`[outbox] ${label} -> ${status}`);
      return;
    }
    if (isPermanentFailure(status)) {
      console.error(`[outbox] ${label} rejected with ${status}, dropping`);
      return;
    }
    console.error(`[outbox] ${label} -> ${status}, queued for retry`);
  } catch (err) {
    console.error(`[outbox] ${label} failed (${err?.cause?.code || err?.message}), queued for retry`);
  }
  enqueue(route, body, label);
}

let flushing = false;
async function flushOutbox() {
  if (flushing) return;
  flushing = true;
  try {
    const files = fs.readdirSync(OUTBOX_DIR).filter((f) => f.endsWith(".json")).sort();
    if (files.length > 0) console.warn(`[outbox] ${files.length} pending delivery(s), retrying`);
    for (const name of files) {
      const file = path.join(OUTBOX_DIR, name);
      let item;
      try {
        item = JSON.parse(fs.readFileSync(file, "utf8"));
      } catch {
        fs.unlinkSync(file);
        continue;
      }
      if (Date.now() - item.createdAt > OUTBOX_MAX_AGE_MS) {
        console.error(`[outbox] ${item.label} undelivered for 7 days, dropping`);
        fs.unlinkSync(file);
        continue;
      }
      let status;
      try {
        status = await postToApp(item.route, item.body);
      } catch {
        break; // app still unreachable — keep the rest for the next round
      }
      if (status < 300 || isPermanentFailure(status)) {
        console.log(`[outbox] retried ${item.label} -> ${status}`);
        fs.unlinkSync(file);
      } else {
        item.attempts += 1;
        fs.writeFileSync(file, JSON.stringify(item));
        break;
      }
    }
  } finally {
    flushing = false;
  }
}
setInterval(flushOutbox, 30 * 1000);

// messageTimestamp can be a plain number or a protobuf Long — normalize to a JSON-safe number
function toUnixSeconds(ts) {
  if (ts == null) return null;
  if (typeof ts === "number") return ts;
  if (typeof ts === "object" && typeof ts.toNumber === "function") return ts.toNumber();
  return Number(ts);
}

class ContactStore {
  constructor(filePath) {
    this.filePath = filePath;
    this.contacts = {};
  }

  load() {
    try {
      if (fs.existsSync(this.filePath)) {
        const data = fs.readFileSync(this.filePath, "utf8");
        this.contacts = JSON.parse(data || "{}");
        console.log(`[ContactStore] Loaded ${Object.keys(this.contacts).length} contacts`);
      }
    } catch (err) {
      console.error("[ContactStore] failed to load:", err);
    }
  }

  save() {
    const dir = path.dirname(this.filePath);
    fs.promises
      .mkdir(dir, { recursive: true })
      .then(() =>
        fs.promises.writeFile(
          this.filePath,
          JSON.stringify(this.contacts, null, 2),
          "utf8"
        )
      )
      .catch((err) => {
        console.error("[ContactStore] failed to save:", err);
      });
  }

  update(list) {
    if (!Array.isArray(list)) return;
    let changed = false;
    for (const item of list) {
      const jid = item.id || item.lid || item.phoneNumber;
      if (!jid) continue;

      const displayName = item.name || item.notify || null;
      if (!displayName) continue;

      if (!this.contacts[jid] || this.contacts[jid].name !== displayName) {
        this.contacts[jid] = {
          jid,
          name: displayName,
          notify: item.notify || null
        };
        changed = true;
      }
    }
    if (changed) {
      this.save();
    }
  }
}

function extractText(m) {
  if (!m) return "";
  return (
    m?.conversation ||
    m?.extendedTextMessage?.text ||
    m?.imageMessage?.caption ||
    m?.videoMessage?.caption ||
    m?.documentMessage?.caption ||
    m?.documentWithCaptionMessage?.message?.documentMessage?.caption ||
    m?.ephemeralMessage?.message?.conversation ||
    m?.ephemeralMessage?.message?.extendedTextMessage?.text ||
    m?.viewOnceMessage?.message?.imageMessage?.caption ||
    m?.viewOnceMessage?.message?.videoMessage?.caption ||
    m?.viewOnceMessageV2?.message?.imageMessage?.caption ||
    m?.viewOnceMessageV2?.message?.videoMessage?.caption ||
    m?.buttonsResponseMessage?.selectedDisplayText ||
    m?.listResponseMessage?.title ||
    m?.templateButtonReplyMessage?.selectedDisplayText ||
    m?.reactionMessage?.text ||
    ""
  );
}

function extractMedia(m) {
  if (!m) return null;
  if (m.imageMessage) return { type: "image", mimeType: m.imageMessage.mimetype || "image/jpeg" };
  if (m.stickerMessage) return { type: "image", mimeType: m.stickerMessage.mimetype || "image/webp" };
  if (m.videoMessage) return { type: "video", mimeType: m.videoMessage.mimetype || "video/mp4" };
  if (m.audioMessage) return { type: "audio", mimeType: m.audioMessage.mimetype || "audio/ogg" };
  if (m.documentMessage) return { type: "document", mimeType: m.documentMessage.mimetype || "application/octet-stream" };
  if (m.viewOnceMessage?.message?.imageMessage) return { type: "image", mimeType: m.viewOnceMessage.message.imageMessage.mimetype || "image/jpeg" };
  if (m.viewOnceMessage?.message?.videoMessage) return { type: "video", mimeType: m.viewOnceMessage.message.videoMessage.mimetype || "video/mp4" };
  return null;
}

async function downloadAndCacheMedia(userId, msg, mediaInfo, PORT) {
  if (!mediaInfo) return;
  try {
    const session = sessions.get(userId);
    const buffer = await downloadMediaMessage(
      msg,
      "buffer",
      {},
      {
        logger: pino({ level: "silent" }),
        reuploadRequest: session?.sock?.updateMediaMessage,
      }
    );
    if (buffer && buffer.length < 10 * 1024 * 1024) {
      const cacheKey = `${userId}:${msg.key.id}`;
      mediaCache.set(cacheKey, {
        buffer,
        mimeType: mediaInfo.mimeType,
        createdAt: Date.now(),
      });
      const waPublicUrl =
        process.env.WA_SERVICE_PUBLIC_URL ||
        `http://localhost:${PORT}`;
      const mediaUrl = `${waPublicUrl}/session/${userId}/media/${msg.key.id}`;
      console.log(
        `[wa-service] media cached: ${cacheKey} size=${buffer.length} url=${mediaUrl}`
      );
    } else if (buffer) {
      console.log(
        `[wa-service] media too large (${buffer.length} bytes), skipping cache`
      );
    }
  } catch (err) {
    console.error(
      `[wa-service] media download failed:`,
      err?.message || err
    );
  }
}

async function forwardHistoryBatch(userId, batch) {
  if (batch.length === 0) return;
  console.log(`[${userId}] history: forwarding ${batch.length} messages`);
  for (let i = 0; i < batch.length; i += HISTORY_FORWARD_CHUNK) {
    const chunk = batch.slice(i, i + HISTORY_FORWARD_CHUNK);
    await deliver(
      "/api/webhook/whatsapp/history",
      { userId, messages: chunk },
      `history ${userId} ${i + chunk.length}/${batch.length}`
    );
  }
}

async function forwardContacts(userId, contacts) {
  if (!contacts || contacts.length === 0) return;
  const payload = {
    userId,
    contacts: contacts.map(c => ({
      jid: c.id || c.lid || c.phoneNumber || null,
      name: c.name || c.notify || null
    })).filter(c => c.jid && c.name)
  };

  if (payload.contacts.length === 0) return;

  await deliver(
    "/api/webhook/whatsapp/contacts",
    payload,
    `contacts ${userId} (${payload.contacts.length})`
  );
}

async function createSession(userId) {
  const authPath = path.join(__dirname, "auth", userId);

  const { state, saveCreds } = await useMultiFileAuthState(authPath);
  const { version } = await fetchLatestBaileysVersion();

  const sock = makeWASocket({
    version,
    auth: state,
    logger: pino({ level: "silent" }),
    printQRInTerminal: true,
    // A desktop identity is what makes WhatsApp send the full chat history on link;
    // Baileys' default shouldSyncHistoryMessage drops the FULL sync type, so allow it.
    browser: Browsers.macOS("Desktop"),
    syncFullHistory: true,
    shouldSyncHistoryMessage: () => true,
    markOnlineOnConnect: false,
  });

  // Create auth directory if not exists
  if (!fs.existsSync(authPath)) {
    fs.mkdirSync(authPath, { recursive: true });
  }

  const storePath = path.join(authPath, "contacts_store.json");
  const store = new ContactStore(storePath);
  store.load();

  const sessionData = {
    sock,
    qr: null,
    status: "connecting",
    userId,
    cachedHistory: [],
    contactNames: new Map(), // jid/lid/phoneNumber → display name
    lidToPn: new Map(),      // lid@lid → pn@s.whatsapp.net
    store,
  };
  const resolveContactName = (jid, pushName) => {
    if (!jid) return null;

    // 1. Try store contacts first (persisted and reactive)
    const contact = store.contacts[jid];
    if (contact) {
      const displayName = contact.name || contact.notify || null;
      if (displayName) {
        console.log(`[wa-service/resolveContactName] found ${jid} in store contacts: "${displayName}"`);
        return displayName;
      }
    }

    // 2. Try in-memory contactNames map
    if (sessionData.contactNames.has(jid)) {
      const name = sessionData.contactNames.get(jid);
      console.log(`[wa-service/resolveContactName] found ${jid} in contactNames: "${name}"`);
      return name;
    }

    // For @lid JIDs: cross-reference via lidToPn
    if (jid.endsWith("@lid")) {
      const pnJid = sessionData.lidToPn.get(jid);
      if (pnJid) {
        const pnContact = store.contacts[pnJid];
        if (pnContact) {
          const displayName = pnContact.name || pnContact.notify || null;
          if (displayName) {
            console.log(`[wa-service/resolveContactName] found LID ${jid} via PN ${pnJid} in store: "${displayName}"`);
            return displayName;
          }
        }
        if (sessionData.contactNames.has(pnJid)) {
          const name = sessionData.contactNames.get(pnJid);
          console.log(`[wa-service/resolveContactName] found LID ${jid} via PN ${pnJid} in contactNames: "${name}"`);
          return name;
        }
      }
    }

    // 3. Fall back to pushName
    if (pushName) {
      console.log(`[wa-service/resolveContactName] fallback to pushName for ${jid}: "${pushName}"`);
      return pushName;
    }
    console.log(`[wa-service/resolveContactName] no name found for ${jid}`);
    return null;
  };
  sessionData.resolveContactName = resolveContactName;

  sessions.set(userId, sessionData);

  sock.ev.on("connection.update", async (update) => {
    const { connection, lastDisconnect, qr } = update;

    if (qr) {
      sessionData.qr = qr;
      sessionData.status = "waiting_scan";
      console.log(`[${userId}] QR ready`);
    }

    if (connection === "open") {
      sessionData.status = "connected";
      sessionData.qr = null;
      const jid = sock.user?.id ?? "";
      const number = jid ? jid.split(":")[0].split("@")[0] : null;
      console.log(`[${userId}] Connected as ${number ?? "unknown"}`);

      // Forward persisted contacts from store immediately on connection open
      const persistedContacts = Object.values(store.contacts);
      if (persistedContacts.length > 0) {
        console.log(`[${userId}] forwarding ${persistedContacts.length} persisted contacts from store on connect`);
        forwardContacts(userId, persistedContacts).catch((err) =>
          console.error(`[${userId}] failed to forward persisted contacts:`, err)
        );
      }

      fetch(`${NEXT_APP_URL}/api/whatsapp/connected`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "x-webhook-secret": WEBHOOK_SECRET,
        },
        body: JSON.stringify({ userId, number: number ?? "" }),
      })
        .then((r) =>
          console.log(`[${userId}] /connected callback: ${r.status}`)
        )
        .catch((err) =>
          console.error(`[${userId}] /connected callback error:`, err)
        );
    }

    if (connection === "close") {
      const statusCode = lastDisconnect?.error?.output?.statusCode;
      const errMessage = lastDisconnect?.error?.message;
      const reasonName = Object.keys(DisconnectReason).find(
        (k) => DisconnectReason[k] === statusCode
      );
      const shouldReconnect = statusCode !== DisconnectReason.loggedOut;

      sessionData.status = "disconnected";
      console.log(
        `[${userId}] Disconnected. statusCode=${statusCode} reason=${reasonName ?? "unknown"} message="${errMessage}" Reconnect: ${shouldReconnect}`
      );

      // Tear down the old socket fully before spinning up a new one — a stale socket left
      // alive alongside a fresh one causes a concurrent-connection conflict, which WhatsApp
      // resolves by killing one side with statusCode=401 "Intentional Logout"
      sock.ev.removeAllListeners();
      try {
        if (sock.ws) sock.ws.close();
        sock.end(undefined);
      } catch {}

      // Notify Next.js so wa_connected resets to false in DB
      fetch(`${NEXT_APP_URL}/api/whatsapp/disconnected`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "x-webhook-secret": WEBHOOK_SECRET,
        },
        body: JSON.stringify({ userId, willReconnect: shouldReconnect }),
      }).catch(() => {});

      sessions.delete(userId);

      if (shouldReconnect) {
        setTimeout(() => {
          // The user may have asked for a new QR/pairing code in the meantime
          if (!sessions.has(userId)) createSession(userId);
        }, 3000);
      }
    }
  });

  sock.ev.on("creds.update", saveCreds);

  // Keep LID → PN map fresh for real-time message name resolution
  sock.ev.on("lid-mapping.update", (mapping) => {
    if (mapping?.lid && mapping?.pn) {
      sessionData.lidToPn.set(`${mapping.lid}@lid`, `${mapping.pn}@s.whatsapp.net`);
      console.log(`[${userId}] lid-mapping.update: ${mapping.lid}@lid → ${mapping.pn}@s.whatsapp.net`);
    }
  });

  sock.ev.on("contacts.upsert", (contacts) => {
    store.update(contacts);
    let named = 0;
    for (const contact of contacts) {
      const displayName = contact.name || contact.notify || null;
      if (!displayName) continue;
      named++;
      if (contact.id) sessionData.contactNames.set(contact.id, displayName);
      if (contact.lid) sessionData.contactNames.set(contact.lid, displayName);
      if (contact.phoneNumber) sessionData.contactNames.set(contact.phoneNumber, displayName);
    }
    if (named > 0) {
      console.log(`[${userId}] contacts.upsert: updated ${named} contact names`);
      forwardContacts(userId, contacts).catch((err) =>
        console.error(`[${userId}] forwardContacts upsert error:`, err)
      );
    }
  });

  sock.ev.on("contacts.update", (updates) => {
    store.update(updates);
    let named = 0;
    for (const update of updates) {
      const displayName = update.name || update.notify || null;
      if (!displayName) continue;
      named++;
      if (update.id) sessionData.contactNames.set(update.id, displayName);
      if (update.lid) sessionData.contactNames.set(update.lid, displayName);
      if (update.phoneNumber) sessionData.contactNames.set(update.phoneNumber, displayName);
    }
    if (named > 0) {
      console.log(`[${userId}] contacts.update: updated ${named} contact names`);
      forwardContacts(userId, updates).catch((err) =>
        console.error(`[${userId}] forwardContacts update error:`, err)
      );
    }
  });

  sock.ev.on("messaging-history.set", async ({ messages, contacts, lidPnMappings, peerDataRequestSessionId }) => {
    console.log(
      `[${userId}] messaging-history.set count=${messages?.length ?? 0} contacts=${contacts?.length ?? 0} lidMappings=${lidPnMappings?.length ?? 0} peerDataRequestSessionId=${peerDataRequestSessionId ?? "none"}`
    );
    if (!messages || messages.length === 0) return;

    // Case A: On-demand older history fetch response
    if (peerDataRequestSessionId && pendingHistoryRequests.has(peerDataRequestSessionId)) {
      const pending = pendingHistoryRequests.get(peerDataRequestSessionId);
      pendingHistoryRequests.delete(peerDataRequestSessionId);
      clearTimeout(pending.timeout);
      pending.resolve(messages);
      return;
    }

    // Update LID → PN mapping (lid part only, without @suffix)
    // LIDMapping: { pn: "628xxx", lid: "97087..." }
    if (lidPnMappings && lidPnMappings.length > 0) {
      for (const mapping of lidPnMappings) {
        if (mapping.lid && mapping.pn) {
          sessionData.lidToPn.set(`${mapping.lid}@lid`, `${mapping.pn}@s.whatsapp.net`);
        }
      }
      console.log(`[${userId}] lidToPn map updated: ${sessionData.lidToPn.size} entries`);
    }

    // Build contact name map indexed by ALL JID formats for each contact:
    // contact.id (preferred), contact.lid (@lid), contact.phoneNumber (@s.whatsapp.net)
    // contact.name = saved in YOUR phone, contact.notify = contact's own WA profile name
    if (contacts && contacts.length > 0) {
      store.update(contacts);
      let named = 0;
      for (const contact of contacts) {
        const displayName = contact.name || contact.notify || null;
        if (!displayName) continue;
        named++;
        if (contact.id) sessionData.contactNames.set(contact.id, displayName);
        if (contact.lid) sessionData.contactNames.set(contact.lid, displayName);
        if (contact.phoneNumber) sessionData.contactNames.set(contact.phoneNumber, displayName);
      }
      console.log(`[${userId}] contactNames map updated: ${named} named / ${contacts.length} total`);
      forwardContacts(userId, contacts).catch((err) =>
        console.error(`[${userId}] forwardContacts history error:`, err)
      );
    }



    // Case B: Passive sync on connect (group by chat, take latest N messages)
    const cutoffSeconds = Math.floor(Date.now() / 1000) - HISTORY_WINDOW_DAYS * 24 * 60 * 60;
    const byChat = new Map();
    for (const msg of messages) {
      if (!msg.message) continue;
      const jid = msg.key.remoteJid;
      if (!isPersonalChat(jid)) continue;
      if ((toUnixSeconds(msg.messageTimestamp) ?? 0) < cutoffSeconds) continue;
      if (!byChat.has(jid)) byChat.set(jid, []);
      byChat.get(jid).push(msg);
    }

    const batch = [];
    for (const [jid, msgs] of byChat) {
      msgs.sort((a, b) => Number(b.messageTimestamp ?? 0) - Number(a.messageTimestamp ?? 0));
      const firstMsg = msgs[0];
      const resolvedName = resolveContactName(jid, firstMsg?.pushName);
      console.log(`[${userId}] history chat: jid=${jid} pushName=${firstMsg?.pushName || 'NONE'} resolved="${resolvedName || 'null'}"`);
      for (const msg of msgs.slice(0, HISTORY_PER_CHAT_LIMIT)) {
        const text = extractText(msg.message);
        if (!text) continue;
        batch.push({
          sender: jid,
          message: text,
          name: resolveContactName(jid, msg.pushName),
          timestamp: toUnixSeconds(msg.messageTimestamp),
          messageId: msg.key.id,
          fromMe: !!msg.key.fromMe,
        });
      }
    }

    // History arrives in several chunks — accumulate so sync-history can replay all of them
    sessionData.cachedHistory = [...(sessionData.cachedHistory || []), ...batch].slice(
      -CACHED_HISTORY_MAX
    );
    forwardHistoryBatch(userId, batch).catch((err) =>
      console.error(`[${userId}] history forward unhandled:`, err)
    );
  });

  sock.ev.on("messages.upsert", async ({ messages, type }) => {
    console.log(
      `[${userId}] messages.upsert type=${type} count=${messages.length}`
    );
    if (type !== "notify") return;

    for (const msg of messages) {
      console.log(
        `[${userId}] msg fromMe=${msg.key.fromMe} remoteJid=${
          msg.key.remoteJid
        } hasMessage=${!!msg.message}`
      );
      if (msg.key.fromMe) continue;
      if (!msg.message) continue;
      if (!isPersonalChat(msg.key.remoteJid)) continue;

      const text = extractText(msg.message);
      const mediaInfo = extractMedia(msg.message);

      if (!text && !mediaInfo) continue;

      const sender = msg.key.remoteJid ?? "";
      const senderName = resolveContactName(sender, msg.pushName);

      let mediaType = mediaInfo ? mediaInfo.type : null;

      if (mediaInfo) {
        downloadAndCacheMedia(userId, msg, mediaInfo, PORT);
      }

      console.log(
        `[wa-service] message from ${sender}: "${text.slice(0, 60)}" mediaType=${mediaType}`
      );
      console.log(
        `[wa-service] forwarding to ${NEXT_APP_URL}/api/webhook/whatsapp`
      );

      deliver(
        "/api/webhook/whatsapp",
        {
          userId,
          sender,
          message: text,
          name: senderName,
          timestamp: toUnixSeconds(msg.messageTimestamp),
          messageId: msg.key.id,
          media_url: null,
          media_type: mediaType,
          media_size: null,
          media_status: mediaInfo ? "downloading" : "none",
        },
        `message ${msg.key.id}`
      ).catch((err) => console.error("[wa-service] webhook forward error:", err));
    }
  });

  return sessionData;
}

async function loadExistingSessions() {
  const authDir = path.join(__dirname, "auth");

  if (!fs.existsSync(authDir)) return;

  const userIds = fs
    .readdirSync(authDir, { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .map((entry) => entry.name)
    // Only restore real Baileys sessions — the volume root also contains
    // filesystem dirs like lost+found that must not become sessions
    .filter((name) => fs.existsSync(path.join(authDir, name, "creds.json")));
  console.log(`[startup] Loading ${userIds.length} existing sessions...`);

  for (const userId of userIds) {
    try {
      await createSession(userId);
    } catch (err) {
      console.error(`[startup] failed to restore session ${userId}:`, err);
    }
  }
}

// Drop whatever half-linked session exists and wait until a new one can be linked
// (WhatsApp accepts both a QR scan and a pairing code once the first QR is issued).
async function startFreshSession(userId) {
  const authPath = path.join(__dirname, "auth", userId);

  const stale = sessions.get(userId);
  if (stale) {
    sessions.delete(userId);
    stale.sock.ev.removeAllListeners();
    try {
      stale.sock.end(undefined);
    } catch {}
  }

  // Delete stale auth so Baileys generates a new QR instead of trying to resume logged-out session
  if (fs.existsSync(authPath)) {
    fs.rmSync(authPath, { recursive: true, force: true });
    console.log(`[${userId}] Cleared stale auth, starting fresh session`);
  }

  const sessionData = await createSession(userId);

  // Wait up to 30s for QR or connected (network can be slow on fetchLatestBaileysVersion)
  await new Promise((resolve) => {
    const check = setInterval(() => {
      if (sessionData.qr || sessionData.status === "connected") {
        clearInterval(check);
        resolve();
      }
    }, 500);
    setTimeout(() => {
      clearInterval(check);
      resolve();
    }, 30000);
  });

  return sessionData;
}

app.post("/session/:userId/connect", async (req, res) => {
  const { userId } = req.params;
  const QRCode = require("qrcode");

  let sessionData;

  if (sessions.has(userId)) {
    sessionData = sessions.get(userId);
    if (sessionData.status === "connected") {
      return res.json({ status: "connected" });
    }
    if (sessionData.qr) {
      const qr = await QRCode.toDataURL(sessionData.qr);
      return res.json({ status: "waiting_scan", qr });
    }
  }

  sessionData = await startFreshSession(userId);

  if (sessionData.status === "connected") {
    return res.json({ status: "connected" });
  }

  if (!sessionData.qr) {
    return res.status(504).json({ error: "QR timeout — coba lagi" });
  }

  const qr = await QRCode.toDataURL(sessionData.qr);
  res.json({ status: "waiting_scan", qr });
});

// Link with an 8-character code typed into WhatsApp, for users whose only device is the
// phone that holds the WhatsApp account and who therefore cannot scan a QR.
app.post("/session/:userId/pair", async (req, res) => {
  const { userId } = req.params;
  const phoneNumber = String(req.body?.phoneNumber ?? "");
  if (!/^\d{8,15}$/.test(phoneNumber)) {
    return res.status(400).json({ error: "phoneNumber tidak valid" });
  }

  if (sessions.get(userId)?.status === "connected") {
    return res.json({ status: "connected" });
  }

  // Always start fresh: a code belongs to the number and keys it was requested with
  const sessionData = await startFreshSession(userId);
  if (sessionData.status === "connected") {
    return res.json({ status: "connected" });
  }
  if (!sessionData.qr) {
    return res.status(504).json({ error: "WhatsApp tidak merespons — coba lagi" });
  }

  try {
    const code = await sessionData.sock.requestPairingCode(phoneNumber);
    res.json({ status: "waiting_code", code });
  } catch (err) {
    console.error(`[${userId}] pairing code failed:`, err);
    res.status(502).json({ error: "Gagal meminta kode — coba lagi" });
  }
});

app.get("/session/:userId/qr", async (req, res) => {
  const session = sessions.get(req.params.userId);

  if (!session) {
    return res.json({ status: "not_found" });
  }

  if (session.status === "connected") {
    return res.json({ status: "connected" });
  }

  if (!session.qr) {
    return res.json({
      status: "waiting",
      message: "QR belum siap, coba lagi 2 detik",
    });
  }

  try {
    const QRCode = require("qrcode");
    const qrBase64 = await QRCode.toDataURL(session.qr);
    res.json({ status: "waiting_scan", qr: qrBase64 });
  } catch (err) {
    res.json({ status: "waiting_scan", qr: session.qr });
  }
});

app.get("/session/:userId/status", (req, res) => {
  const session = sessions.get(req.params.userId);

  if (!session) {
    return res.json({ status: "not_found", connected: false });
  }

  const jid = session.sock?.user?.id ?? "";
  const number = jid ? jid.split(":")[0].split("@")[0] : undefined;

  res.json({
    status: session.status,
    connected: session.status === "connected",
    number: number || undefined,
  });
});

app.get("/session/:userId/contacts", (req, res) => {
  const session = sessions.get(req.params.userId);
  if (!session) {
    return res.json({ success: false, error: "Session not found" });
  }
  const contacts = Object.values(session.store.contacts);
  res.json({ success: true, contacts });
});

app.post("/session/:userId/send", async (req, res) => {
  const session = sessions.get(req.params.userId);

  if (!session || session.status !== "connected") {
    return res
      .status(400)
      .json({ success: false, error: "Session tidak connected" });
  }

  const { to, message } = req.body;

  if (!to || !message) {
    return res
      .status(400)
      .json({ success: false, error: "to dan message wajib diisi" });
  }

  try {
    const jid = to.includes("@") ? to : `${to}@s.whatsapp.net`;
    const sendOnce = () => session.sock.sendMessage(jid, { text: message });
    try {
      await sendOnce();
    } catch (firstErr) {
      if (String(firstErr).includes("Connection Closed")) {
        console.log(
          `[${req.params.userId}] Connection Closed on send, retry in 3s...`
        );
        await new Promise((r) => setTimeout(r, 3000));
        await sendOnce();
      } else {
        throw firstErr;
      }
    }
    res.json({ success: true });
  } catch (err) {
    console.error(`[${req.params.userId}] Send error:`, err);
    res.status(500).json({ success: false, error: String(err) });
  }
});

app.post("/session/:userId/disconnect", async (req, res) => {
  const session = sessions.get(req.params.userId);

  if (!session) {
    return res.json({ success: true, message: "Session tidak ditemukan" });
  }

  await session.sock.logout();
  sessions.delete(req.params.userId);
  res.json({ success: true });
});

// On-demand older-history fetch (Tier 2 "load N more" — triggered by inbox scroll-to-top)
app.post("/session/:userId/fetch-history", async (req, res) => {
  const session = sessions.get(req.params.userId);

  if (!session || session.status !== "connected") {
    return res.status(400).json({ success: false, error: "Session tidak connected" });
  }

  const { chatJid, oldestMsgKey, oldestMsgTimestamp, count } = req.body;

  if (!chatJid || !oldestMsgKey || !oldestMsgTimestamp) {
    return res.status(400).json({
      success: false,
      error: "chatJid, oldestMsgKey, dan oldestMsgTimestamp wajib diisi",
    });
  }

  try {
    const { peerDataRequestSessionId } = await session.sock.fetchMessageHistory(
      count || 5,
      oldestMsgKey,
      oldestMsgTimestamp
    );

    const messages = await new Promise((resolve, reject) => {
      const timeout = setTimeout(() => {
        pendingHistoryRequests.delete(peerDataRequestSessionId);
        reject(new Error("History fetch timed out"));
      }, 25000);
      pendingHistoryRequests.set(peerDataRequestSessionId, { resolve, timeout });
    });

    const batch = [];
    for (const msg of messages) {
      if (!msg.message) continue;
      const text = extractText(msg.message);
      if (!text) continue;
      batch.push({
        sender: msg.key.remoteJid ?? chatJid,
        message: text,
        name: session.resolveContactName(msg.key.remoteJid ?? chatJid, msg.pushName),
        timestamp: toUnixSeconds(msg.messageTimestamp),
        messageId: msg.key.id,
        fromMe: !!msg.key.fromMe,
      });
    }

    forwardHistoryBatch(req.params.userId, batch);
    res.json({ success: true, count: batch.length });
  } catch (err) {
    console.error(`[${req.params.userId}] fetch-history error:`, err);
    res.status(500).json({ success: false, error: String(err) });
  }
});

// Re-forward previously cached history batch — called by Next.js ~10s after connect
// to catch the case where messaging-history.set fired after the connected callback
app.post("/session/:userId/sync-history", (req, res) => {
  const session = sessions.get(req.params.userId);
  if (!session) {
    return res.status(404).json({ success: false, error: "Session not found" });
  }
  const cached = session.cachedHistory || [];
  console.log(`[${req.params.userId}] sync-history triggered, cached=${cached.length} messages`);
  if (cached.length > 0) {
    forwardHistoryBatch(req.params.userId, cached).catch(() => {});
  }
  res.json({ success: true, count: cached.length });
});

app.get("/session/:userId/media/:messageId", (req, res) => {
  const { userId, messageId } = req.params;
  const entry = mediaCache.get(`${userId}:${messageId}`);
  if (!entry) return res.status(404).json({ error: "not found or expired" });
  res.set("Content-Type", entry.mimeType);
  res.set("Cache-Control", "public, max-age=3600");
  res.send(entry.buffer);
});

app.get("/media/:messageId", (req, res) => {
  const { messageId } = req.params;
  for (const [key, entry] of mediaCache.entries()) {
    if (key.endsWith(`:${messageId}`)) {
      res.set("Content-Type", entry.mimeType);
      res.set("Cache-Control", "public, max-age=3600");
      return res.send(entry.buffer);
    }
  }
  res.status(404).json({ error: "not found or expired" });
});

// Baileys emits async errors outside request handlers — without these guards a
// single socket error kills every session until someone manually restarts the process
process.on("uncaughtException", (err) => {
  console.error("[fatal] uncaughtException:", err);
  process.exit(1);
});
process.on("unhandledRejection", (err) => {
  console.error("[fatal] unhandledRejection:", err);
  process.exit(1);
});

// Listen first so the API is reachable even if session restore is slow or fails
app.listen(PORT, () => {
  console.log(`WA Service running at http://localhost:${PORT}`);
  console.log(`   Health: http://localhost:${PORT}/health`);
});

loadExistingSessions().catch((err) => {
  console.error("[startup] loadExistingSessions failed:", err);
});
