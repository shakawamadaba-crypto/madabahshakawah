const express = require("express");
const cors = require("cors");
const fs = require("fs");
const path = require("path");
const mime = require("mime-types");
const qrcode = require("qrcode-terminal");
const { Client, LocalAuth } = require("whatsapp-web.js");

let puppeteer;
try { puppeteer = require("puppeteer"); } catch (e) { puppeteer = null; }

const app = express();
const PORT = process.env.PORT || 3000;
const WHATSAPP_NUMBER = "00962778003080";
const DISABLE_WHATSAPP = String(process.env.DISABLE_WHATSAPP || "false").toLowerCase() === "true";

app.use(cors());
app.use(express.json({ limit: "80mb" }));
app.use(express.urlencoded({ extended: true, limit: "80mb" }));
app.use(express.static(__dirname));

const uploadsDir = path.join(__dirname, "uploads");
if (!fs.existsSync(uploadsDir)) fs.mkdirSync(uploadsDir, { recursive: true });
app.use("/uploads", express.static(uploadsDir));

const DIRECTORATES = {
  investment: { name: "مديرية الاستثمار", file: "مديرية_الاستثمار.html" },
  works: { name: "مديرية الأشغال والخدمات الهندسية", file: "مديرية_الأشغال_والخدمات_الهندسية.html" },
  planning: { name: "مديرية التخطيط والتنظيم", file: "مديرية_التخطيط_والتنظيم.html" },
  maintenance: { name: "مديرية الحركة والصيانة", file: "مديرية_الحركة_والصيانة.html" },
  gardens: { name: "مديرية الخدمات الزراعية والحدائق والمنتزهات", file: "مديرية_الخدمات_الزراعية_والحدائق_والمنتزهات.html" },
  health: { name: "مديرية الشؤون الصحية والبيئية", file: "مديرية_الشؤون_الصحية_والبيئية.html" },
  licenses: { name: "مديرية رخص المهن", file: "مديرية_رخص_المهن.html" },
  areas: { name: "مديرية شؤون المناطق", file: "مديرية_شؤون_المناطق.html" }
};

function normalizeArabic(value) {
  return String(value || "")
    .replace(/[أإآ]/g, "ا")
    .replace(/ة/g, "ه")
    .replace(/ى/g, "ي")
    .replace(/\s+/g, " ")
    .trim();
}

function getDirectorateKey(value) {
  const raw = decodeURIComponent(String(value || "")).trim();
  if (DIRECTORATES[raw]) return raw;
  const normalized = normalizeArabic(raw);

  const aliases = {
    investment: ["استثمار", "مديريه الاستثمار"],
    works: ["اشغال", "هندسيه", "الخدمات الهندسيه", "مديريه الاشغال والخدمات الهندسيه"],
    planning: ["تخطيط", "تنظيم", "مديريه التخطيط والتنظيم"],
    maintenance: ["حركه", "صيانه", "مديريه الحركه والصيانه"],
    gardens: ["زراعيه", "حدائق", "منتزهات", "مديريه الخدمات الزراعيه والحدائق والمنتزهات"],
    health: ["صحيه", "بيئيه", "الشؤون الصحيه", "مديريه الشؤون الصحيه والبيئيه"],
    licenses: ["رخص", "مهن", "مديريه رخص المهن"],
    areas: ["مناطق", "شؤون المناطق", "مديريه شؤون المناطق"]
  };

  for (const [key, words] of Object.entries(aliases)) {
    if (words.some(w => normalized.includes(normalizeArabic(w)))) return key;
  }

  for (const [key, item] of Object.entries(DIRECTORATES)) {
    if (normalizeArabic(item.name) === normalized) return key;
  }

  return null;
}

function nowArabic() {
  return new Date().toLocaleString("ar-JO", { timeZone: "Asia/Amman" });
}

function saveDataUrl(fileObject, prefix = "reply") {
  if (!fileObject || !fileObject.data || !String(fileObject.data).startsWith("data:")) return null;
  const match = String(fileObject.data).match(/^data:([^;]+);base64,(.+)$/);
  if (!match) return null;
  const mimetype = match[1];
  const base64 = match[2];
  const ext = mime.extension(mimetype) || "bin";
  const safeName = String(fileObject.name || `${prefix}.${ext}`).replace(/[\\/:*?"<>|]/g, "_");
  const filename = `${prefix}-${Date.now()}-${Math.round(Math.random() * 1e9)}-${safeName}`;
  const filepath = path.join(uploadsDir, filename);
  fs.writeFileSync(filepath, Buffer.from(base64, "base64"));
  return { url: `/uploads/${filename}`, type: mimetype, name: safeName };
}

let messages = [];
let adminReplies = [];
let directorateMessages = {};
for (const key of Object.keys(DIRECTORATES)) directorateMessages[key] = [];

app.get("/", (req, res) => {
  const adminPath = path.join(__dirname, "adminpage.html");
  if (fs.existsSync(adminPath)) return res.sendFile(adminPath);
  const links = Object.entries(DIRECTORATES).map(([key, d]) => `<li><a href="/${encodeURIComponent(d.file)}">${d.name}</a> - /directorate-messages/${key}</li>`).join("");
  res.send(`<!doctype html><html lang="ar" dir="rtl"><meta charset="utf-8"><body style="font-family:Arial;padding:30px"><h1>Municipality Railway Server</h1><p>Server is running.</p><ul>${links}</ul></body></html>`);
});

app.get("/health", (req, res) => {
  res.json({ success: true, status: "running", port: PORT, whatsappNumber: WHATSAPP_NUMBER, whatsappDisabled: DISABLE_WHATSAPP, directorates: DIRECTORATES });
});

app.get("/directorates", (req, res) => res.json(DIRECTORATES));
app.get("/messages", (req, res) => res.json(messages));
app.get("/admin-replies", (req, res) => res.json(adminReplies));
app.get("/processed-messages", (req, res) => res.json(adminReplies));

app.post("/send-to-directorate", (req, res) => {
  const data = req.body || {};
  const key = getDirectorateKey(data.directorate || data.targetDirectorate || data.directorateKey || data.key);

  if (!key) {
    return res.status(400).json({ success: false, message: "Directorate is required or not recognized", received: data.directorate || data.targetDirectorate || data.directorateKey });
  }

  const id = String(data.id || data.requestId || Date.now());
  const item = {
    ...data,
    id,
    requestId: data.requestId || id,
    directorateKey: key,
    targetDirectorate: DIRECTORATES[key].name,
    directorate: DIRECTORATES[key].name,
    name: data.name || data.senderName || "مرسل واتساب",
    phone: data.phone || data.number || "",
    ticket: data.ticket || data.code || id,
    description: data.description || data.details || data.body || data.message || "",
    body: data.body || data.message || data.details || data.description || "",
    media: data.media || "",
    mediaType: data.mediaType || data.type || "",
    status: "طلب جديد",
    receivedAt: nowArabic(),
    date: data.date || data.timestamp || nowArabic()
  };

  directorateMessages[key].unshift(item);
  console.log(`✅ Sent to ${DIRECTORATES[key].name}:`, item.ticket);
  res.json({ success: true, key, directorate: DIRECTORATES[key].name, item });
});

app.get("/directorate-messages/:directorate", (req, res) => {
  const key = getDirectorateKey(req.params.directorate);
  if (!key) return res.status(404).json([]);
  res.json(directorateMessages[key] || []);
});

function handleReplyToAdmin(req, res) {
  const data = req.body || {};
  const key = getDirectorateKey(data.directorateKey || data.directorate || data.targetDirectorate);
  const savedMedia = Array.isArray(data.media) ? data.media.map(m => saveDataUrl(m, "reply")).filter(Boolean) : [];

  const reply = {
    ...data,
    id: String(Date.now()),
    requestId: String(data.requestId || data.ticket || ""),
    directorateKey: key || data.directorateKey || "",
    directorate: key ? DIRECTORATES[key].name : (data.directorate || "مديرية"),
    media: savedMedia,
    returnedAt: nowArabic(),
    status: data.status || "تم التنفيذ"
  };

  adminReplies.unshift(reply);

  if (key && directorateMessages[key]) {
    directorateMessages[key] = directorateMessages[key].filter(x => String(x.id) !== String(data.requestId));
  }

  messages.unshift({
    id: Date.now(),
    name: reply.directorate,
    number: data.phone || "",
    body: data.message || data.reply || "تمت معالجة الطلب",
    type: "directorate-response",
    media: savedMedia[0] ? savedMedia[0].url : "",
    mediaType: savedMedia[0] ? savedMedia[0].type : "",
    timestamp: reply.returnedAt,
    reply
  });

  console.log("✅ Reply received from directorate:", reply.directorate);
  res.json({ success: true, message: "Reply received by admin page", reply });
}

app.post("/reply-to-admin", handleReplyToAdmin);
app.post("/directorate-response", handleReplyToAdmin);

app.post("/clear-memory", (req, res) => {
  messages = [];
  adminReplies = [];
  for (const key of Object.keys(DIRECTORATES)) directorateMessages[key] = [];
  res.json({ success: true });
});

function getPuppeteerConfig() {
  const isRailway = !!process.env.RAILWAY_ENVIRONMENT;

  if (isRailway) {
    return {
      headless: true,
      args: [
        "--no-sandbox",
        "--disable-setuid-sandbox",
        "--disable-dev-shm-usage",
        "--disable-gpu"
      ]
    };
  }

  return {
    executablePath: "C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe",
    headless: true,
    args: [
      "--no-sandbox",
      "--disable-setuid-sandbox",
      "--disable-dev-shm-usage",
      "--disable-gpu"
    ]
  };
}

function startWhatsApp() {
  if (DISABLE_WHATSAPP) {
    console.log("⚠️ WhatsApp disabled by DISABLE_WHATSAPP=true");
    return;
  }

  const client = new Client({
  authStrategy: new LocalAuth({
    clientId: "municipality-whatsapp"
  }),
  puppeteer: getPuppeteerConfig()
});

  client.on("qr", qr => {
    console.log("====================================");
    console.log("Scan this QR using WhatsApp number:", WHATSAPP_NUMBER);
    console.log("====================================");
    qrcode.generate(qr, { small: true });
  });

  client.on("ready", () => {
    console.log("✅ WhatsApp client is ready");
    console.log("📱 Linked WhatsApp number:", WHATSAPP_NUMBER);
  });

  client.on("auth_failure", msg => console.error("❌ WhatsApp authentication failed:", msg));
  client.on("disconnected", reason => console.log("⚠️ WhatsApp disconnected:", reason));

  client.on("message", async msg => {
    try {
      const contact = await msg.getContact();
      let mediaUrl = "";
      let mediaType = msg.type || "text";

      if (msg.hasMedia) {
        const media = await msg.downloadMedia();
        if (media && media.data) {
          const ext = mime.extension(media.mimetype) || "bin";
          const filename = `whatsapp-${Date.now()}-${Math.round(Math.random() * 1e9)}.${ext}`;
          fs.writeFileSync(path.join(uploadsDir, filename), Buffer.from(media.data, "base64"));
          mediaUrl = `/uploads/${filename}`;
          mediaType = media.mimetype;
        }
      }

      const newMessage = {
        id: Date.now(),
        from: msg.from,
        name: contact.pushname || contact.name || contact.number || "مرسل واتساب",
        number: contact.number || "",
        phone: contact.number || "",
        body: msg.body || "",
        type: mediaType,
        mediaType,
        media: mediaUrl,
        timestamp: nowArabic(),
        date: new Date().toISOString(),
        source: "whatsapp"
      };

      messages.unshift(newMessage);
      console.log("📩 New WhatsApp message received:", newMessage.name);
    } catch (error) {
      console.error("❌ Error receiving WhatsApp message:", error);
    }
  });

  client.initialize().catch(error => {
    console.error("❌ WhatsApp client failed to start. Server will keep running.");
    console.error(error && error.message ? error.message : error);
  });
}

app.listen(PORT, "0.0.0.0", () => {
  console.log("====================================");
  console.log("✅ Municipality Railway Server Running");
  console.log("✅ Port:", PORT);
  console.log("📱 WhatsApp Number:", WHATSAPP_NUMBER);
  console.log("📩 Messages API: /messages");
  console.log("🏢 Directorate API: /directorate-messages/:key");
  console.log("↩️ Reply API: /reply-to-admin");
  console.log("====================================");
  startWhatsApp();
});
