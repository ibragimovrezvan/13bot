import "dotenv/config";
import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import cron from "node-cron";
import AdmZip from "adm-zip";
import { ProxyAgent } from "proxy-agent";
import { Markup, Telegraf } from "telegraf";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const BOT_TOKEN = process.env.BOT_TOKEN;
const REPORT_CHAT_ID = process.env.REPORT_CHAT_ID || "";
const DAILY_REPORT_CRON = process.env.DAILY_REPORT_CRON || "0 21 * * *";
const SALARY_REPORT_CRON = process.env.SALARY_REPORT_CRON || "0 22 5,20 * *";
const TG_PROXY_URL = process.env.TG_PROXY_URL || "";

const BTN_DAY_REPORT = "Отчет за день";
const BTN_DAY_PHOTOS = "Фото за день (zip)";
const BTN_SALARY = "Зарплата за период";
const ACT_DAY_REPORT = "act_day_report";
const ACT_DAY_PHOTOS = "act_day_photos";
const ACT_SALARY = "act_salary";

if (!BOT_TOKEN) {
  throw new Error("BOT_TOKEN not found. Put it in .env file.");
}

const telegrafOptions = {};
if (TG_PROXY_URL) {
  telegrafOptions.telegram = { agent: new ProxyAgent(TG_PROXY_URL) };
  console.log("Proxy enabled for Telegram API.");
}

const bot = new Telegraf(BOT_TOKEN, telegrafOptions);

const dataDir = path.join(__dirname, "data");
const photosRoot = path.join(dataDir, "photos");
const recordsFile = path.join(dataDir, "records.json");
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function nowTime() {
  return new Date().toLocaleTimeString("ru-RU");
}

function formatDate(date = new Date()) {
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, "0");
  const day = String(date.getDate()).padStart(2, "0");
  return `${year}-${month}-${day}`;
}

function getDayPhotoDir(chatId, dateString) {
  return path.join(photosRoot, String(chatId), dateString);
}

async function ensureStorage() {
  await fs.mkdir(dataDir, { recursive: true });
  await fs.mkdir(photosRoot, { recursive: true });
  try {
    await fs.access(recordsFile);
  } catch {
    await fs.writeFile(recordsFile, JSON.stringify([], null, 2), "utf8");
  }
}

async function readRecords() {
  await ensureStorage();
  const raw = await fs.readFile(recordsFile, "utf8");
  try {
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

async function writeRecords(records) {
  await fs.writeFile(recordsFile, JSON.stringify(records, null, 2), "utf8");
}

function parsePrice(text = "") {
  const match = text.replace(",", ".").match(/(\d+(?:\.\d+)?)/);
  return match ? Number(match[1]) : NaN;
}

function pickLargestPhoto(photoArray = []) {
  if (!photoArray.length) return null;
  return photoArray[photoArray.length - 1];
}

async function downloadPhotoByFileId(fileId, outputPath) {
  const url = await bot.telegram.getFileLink(fileId);
  const response = await fetch(url.href);
  if (!response.ok) {
    throw new Error(`Unable to download photo. HTTP ${response.status}`);
  }
  const buffer = Buffer.from(await response.arrayBuffer());
  await fs.writeFile(outputPath, buffer);
}

function calcSummary(records) {
  const count = records.length;
  const total = records.reduce((sum, item) => sum + Number(item.price || 0), 0);
  const yourPart = total * 0.25;
  return { count, total, yourPart };
}

function formatMoney(amount) {
  return `${amount.toFixed(2)} ₽`;
}

function formatDateHuman(date) {
  const day = String(date.getDate()).padStart(2, "0");
  const month = String(date.getMonth() + 1).padStart(2, "0");
  const year = date.getFullYear();
  return `${day}.${month}.${year}`;
}

function filterRecordsByDateRange(records, startDateStr, endDateStr) {
  return records.filter((record) => record.date >= startDateStr && record.date <= endDateStr);
}

function getCurrentSalaryPeriodInfo(now = new Date()) {
  const year = now.getFullYear();
  const month = now.getMonth();
  const day = now.getDate();

  if (day <= 15) {
    const periodStart = new Date(year, month, 1);
    const periodEnd = new Date(year, month, 15);
    const payoutDate = new Date(year, month, 20);
    return { periodStart, periodEnd, payoutDate };
  }

  const periodStart = new Date(year, month, 16);
  const periodEnd = new Date(year, month + 1, 0);
  const payoutDate = new Date(year, month + 1, 5);
  return { periodStart, periodEnd, payoutDate };
}

function getPayoutPeriodInfo(now = new Date()) {
  const year = now.getFullYear();
  const month = now.getMonth();
  const day = now.getDate();

  if (day === 20) {
    const periodStart = new Date(year, month, 1);
    const periodEnd = new Date(year, month, 15);
    return { periodStart, periodEnd, payoutDate: new Date(year, month, 20) };
  }

  if (day === 5) {
    const periodStart = new Date(year, month - 1, 16);
    const periodEnd = new Date(year, month, 0);
    return { periodStart, periodEnd, payoutDate: new Date(year, month, 5) };
  }

  return getCurrentSalaryPeriodInfo(now);
}

function buildMainKeyboard() {
  return Markup.keyboard([[BTN_DAY_REPORT, BTN_DAY_PHOTOS], [BTN_SALARY]]).resize();
}

function buildInlineMenu() {
  return Markup.inlineKeyboard([
    [
      Markup.button.callback(BTN_DAY_REPORT, ACT_DAY_REPORT),
      Markup.button.callback(BTN_DAY_PHOTOS, ACT_DAY_PHOTOS)
    ],
    [Markup.button.callback(BTN_SALARY, ACT_SALARY)]
  ]);
}

async function replyWithKeyboard(ctx, text) {
  await ctx.reply(text, buildInlineMenu());
}

async function sendMessageWithMenu(chatId, text) {
  await bot.telegram.sendMessage(chatId, text, buildInlineMenu());
}

async function buildDayZip(chatId, dateString) {
  const dayDir = getDayPhotoDir(chatId, dateString);
  const zipPath = path.join(dataDir, `${chatId}-${dateString}-cars.zip`);
  const zip = new AdmZip();

  try {
    const files = await fs.readdir(dayDir);
    if (!files.length) {
      return null;
    }
    for (const fileName of files) {
      const fullPath = path.join(dayDir, fileName);
      zip.addLocalFile(fullPath);
    }
    zip.writeZip(zipPath);
    return zipPath;
  } catch {
    return null;
  }
}

async function sendDayReport(chatId, dateString = formatDate()) {
  const records = await readRecords();
  const dayRecords = records.filter((record) => record.chatId === chatId && record.date === dateString);
  const { count, total, yourPart } = calcSummary(dayRecords);

  const text =
    `Отчет за ${dateString}\n` +
    `Машин: ${count}\n` +
    `Сумма услуг: ${formatMoney(total)}\n` +
    `Твои 25%: ${formatMoney(yourPart)}`;

  await sendMessageWithMenu(chatId, text);
}

async function sendDayPhotosZip(chatId, dateString = formatDate()) {
  const zipPath = await buildDayZip(chatId, dateString);
  if (!zipPath) {
    await sendMessageWithMenu(chatId, `За ${dateString} фото не найдены.`);
    return;
  }
  await bot.telegram.sendDocument(chatId, { source: zipPath, filename: `${dateString}-cars.zip` });
  await sendMessageWithMenu(chatId, "Готово. Отправил архив фото за сегодня.");
}

async function sendSalaryForCurrentPeriod(chatId) {
  const records = await readRecords();
  const { periodStart, periodEnd, payoutDate } = getCurrentSalaryPeriodInfo(new Date());
  const filtered = filterRecordsByDateRange(
    records.filter((record) => record.chatId === chatId),
    formatDate(periodStart),
    formatDate(periodEnd)
  );
  const { count, total, yourPart } = calcSummary(filtered);

  const text =
    "Зарплата за текущий период\n" +
    `Период: ${formatDateHuman(periodStart)} - ${formatDateHuman(periodEnd)}\n` +
    `Дата выплаты: ${formatDateHuman(payoutDate)}\n` +
    `Машин: ${count}\n` +
    `Сумма услуг: ${formatMoney(total)}\n` +
    `Твои 25%: ${formatMoney(yourPart)}`;
  await sendMessageWithMenu(chatId, text);
}

async function sendSalaryForPayoutDate(chatId, now = new Date()) {
  const records = await readRecords();
  const { periodStart, periodEnd, payoutDate } = getPayoutPeriodInfo(now);
  const filtered = filterRecordsByDateRange(
    records.filter((record) => record.chatId === chatId),
    formatDate(periodStart),
    formatDate(periodEnd)
  );
  const { count, total, yourPart } = calcSummary(filtered);

  const text =
    "Начисление к выплате\n" +
    `Период: ${formatDateHuman(periodStart)} - ${formatDateHuman(periodEnd)}\n` +
    `День выплаты: ${formatDateHuman(payoutDate)}\n` +
    `Машин: ${count}\n` +
    `Сумма услуг: ${formatMoney(total)}\n` +
    `Твои 25%: ${formatMoney(yourPart)}`;
  await sendMessageWithMenu(chatId, text);
}

bot.start(async (ctx) => {
  await ctx.reply(
    "Привет. Отправляй фото машины с подписью-ценой, например: 1200.\n\n" +
      "Кнопки внизу:\n" +
      "- Отчет за день\n" +
      "- Фото за день (zip)\n" +
      "- Зарплата за период\n\n" +
      "Логика зарплаты:\n" +
      "1-15 число -> выплата 20-го\n" +
      "16-конец месяца -> выплата 5-го",
    buildMainKeyboard()
  );
});

bot.command("day", async (ctx) => {
  await sendDayReport(ctx.chat.id, formatDate());
});

bot.command("photos", async (ctx) => {
  await sendDayPhotosZip(ctx.chat.id, formatDate());
});

bot.command("salary15", async (ctx) => {
  await sendSalaryForCurrentPeriod(ctx.chat.id);
});

bot.command("menu", async (ctx) => {
  await replyWithKeyboard(ctx, "Кнопки обновлены. Выбери нужный пункт.");
});

bot.hears(BTN_DAY_REPORT, async (ctx) => {
  await sendDayReport(ctx.chat.id, formatDate());
});

bot.hears(BTN_DAY_PHOTOS, async (ctx) => {
  await sendDayPhotosZip(ctx.chat.id, formatDate());
});

bot.hears(BTN_SALARY, async (ctx) => {
  await sendSalaryForCurrentPeriod(ctx.chat.id);
});

bot.action(ACT_DAY_REPORT, async (ctx) => {
  await ctx.answerCbQuery();
  await sendDayReport(ctx.chat.id, formatDate());
});

bot.action(ACT_DAY_PHOTOS, async (ctx) => {
  await ctx.answerCbQuery();
  await sendDayPhotosZip(ctx.chat.id, formatDate());
});

bot.action(ACT_SALARY, async (ctx) => {
  await ctx.answerCbQuery();
  await sendSalaryForCurrentPeriod(ctx.chat.id);
});

bot.on("photo", async (ctx) => {
  try {
    const caption = ctx.message.caption || "";
    const price = parsePrice(caption);
    if (!Number.isFinite(price) || price <= 0) {
      await replyWithKeyboard(ctx, "Добавь цену в подпись к фото, например: 1300");
      return;
    }

    const photo = pickLargestPhoto(ctx.message.photo);
    if (!photo?.file_id) {
      await replyWithKeyboard(ctx, "Не получилось получить фото. Попробуй еще раз.");
      return;
    }

    const dateString = formatDate();
    const dayDir = getDayPhotoDir(ctx.chat.id, dateString);
    await fs.mkdir(dayDir, { recursive: true });

    const fileName = `${Date.now()}-${ctx.from.id}.jpg`;
    const localPath = path.join(dayDir, fileName);
    await downloadPhotoByFileId(photo.file_id, localPath);

    const records = await readRecords();
    records.push({
      id: `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
      chatId: ctx.chat.id,
      date: dateString,
      price,
      localPath,
      fileName,
      createdAt: new Date().toISOString(),
      fromId: ctx.from.id
    });
    await writeRecords(records);

    const todayRecords = records.filter((record) => record.chatId === ctx.chat.id && record.date === dateString);
    const { count, total, yourPart } = calcSummary(todayRecords);
    await replyWithKeyboard(
      ctx,
      `Сохранил.\n` +
        `Цена: ${formatMoney(price)}\n` +
        `Сегодня машин: ${count}\n` +
        `Сегодня сумма: ${formatMoney(total)}\n` +
        `Твои 25%: ${formatMoney(yourPart)}`
    );
  } catch (error) {
    console.error(error);
    await replyWithKeyboard(ctx, "Ошибка при сохранении. Попробуй снова.");
  }
});

bot.on("message", async (ctx) => {
  if (!("photo" in ctx.message)) {
    await replyWithKeyboard(ctx, "Отправь фото машины с подписью-ценой, например: 1500");
  }
});

bot.catch((error, ctx) => {
  console.error("Telegraf update error:", error, "update:", ctx?.updateType);
});

if (REPORT_CHAT_ID) {
  cron.schedule(DAILY_REPORT_CRON, async () => {
    try {
      await sendDayReport(REPORT_CHAT_ID, formatDate());
      await sendDayPhotosZip(REPORT_CHAT_ID, formatDate());
    } catch (error) {
      console.error("Daily report error:", error);
    }
  });

  cron.schedule(SALARY_REPORT_CRON, async () => {
    try {
      await sendSalaryForPayoutDate(REPORT_CHAT_ID, new Date());
    } catch (error) {
      console.error("Salary report error:", error);
    }
  });
}

async function launchWithRetry() {
  console.log(`[${nowTime()}] Starting bot process...`);
  while (true) {
    try {
      console.log(`[${nowTime()}] Connecting to Telegram API...`);
      await bot.launch();
      console.log(`[${nowTime()}] Bot started.`);
      break;
    } catch (error) {
      console.error(`[${nowTime()}] Telegram is unreachable. Retrying in 15 seconds...`, error);
      await sleep(15000);
    }
  }
}

await ensureStorage();
await launchWithRetry();

process.once("SIGINT", () => bot.stop("SIGINT"));
process.once("SIGTERM", () => bot.stop("SIGTERM"));
