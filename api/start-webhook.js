/*
  Вебхук бота для Telegram Mini App.
  Разворачивается как serverless-функция Vercel по адресу /api/start-webhook.

  Переменные окружения (Vercel → Project → Settings → Environment Variables):
    BOT_TOKEN      — токен бота от BotFather (обязательно)
    APP_URL        — адрес самого приложения, https://... (обязательно)
    WEBHOOK_SECRET — произвольная строка, доп. защита от поддельных запросов (по желанию)

  После деплоя один раз сообщить Telegram адрес вебхука:
    https://api.telegram.org/bot<BOT_TOKEN>/setWebhook?url=https://<домен>/api/start-webhook&secret_token=<WEBHOOK_SECRET>
*/

const API_BASE = 'https://api.telegram.org';

function getEnv(name) {
  const value = process.env[name];
  return typeof value === 'string' ? value.trim() : '';
}

async function callBot(method, payload) {
  const token = getEnv('BOT_TOKEN');
  if (!token) {
    throw new Error('BOT_TOKEN не задан в переменных окружения');
  }
  const response = await fetch(`${API_BASE}/bot${token}/${method}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload)
  });
  return response.json();
}

function mainKeyboard() {
  const appUrl = getEnv('APP_URL');
  if (!appUrl) {
    return undefined;
  }
  return {
    inline_keyboard: [
      [{ text: '♟ Открыть тренажёр', web_app: { url: appUrl } }],
      [{ text: 'Как играть', callback_data: 'howto' }]
    ]
  };
}

const GREETING = [
  'Привет! Это шахматный тренажёр дебютов.',
  '',
  'Внутри: 16 дебютов, разбор каждого твоего хода — точность, потеря в пешках, что было лучше, — и оценка позиции как в Game Review.',
  '',
  'Жми кнопку ниже или «Train» слева внизу в поле ввода.'
].join('\n');

const HELP = [
  'Как пользоваться:',
  '',
  '1. Открой тренажёр кнопкой ниже.',
  '2. Выбери дебют и сторону — за белых или за чёрных.',
  '3. Играй ходы: приложение подсказывает теорию, а после выхода из книги разбирает каждый твой ход.',
  '',
  'Команды:',
  '/app — открыть тренажёр',
  '/help — эта справка'
].join('\n');

const HOWTO = [
  'Коротко о тренировке:',
  '',
  '• Книжные ходы помечаются значком книги — это теория дебюта.',
  '• После дебюта каждый твой ход получает оценку: лучший, хороший, неточность, ошибка, зевок.',
  '• В панели тренера видно, что именно дал ход и что было сильнее.',
  '• Оценка в сантипешках: + означает перевес белых, − перевес чёрных.'
].join('\n');

async function answerCallback(query) {
  await callBot('answerCallbackQuery', { callback_query_id: query.id });
  if (query.data === 'howto' && query.message) {
    await callBot('sendMessage', {
      chat_id: query.message.chat.id,
      text: HOWTO,
      reply_markup: mainKeyboard()
    });
  }
}

module.exports = async function handler(req, res) {
  if (req.method !== 'POST') {
    res.status(200).json({ ok: true, service: 'chess mini app webhook' });
    return;
  }

  const secret = getEnv('WEBHOOK_SECRET');
  if (secret) {
    const provided = req.headers['x-telegram-bot-api-secret-token'];
    if (provided !== secret) {
      res.status(401).json({ ok: false, error: 'bad secret token' });
      return;
    }
  }

  let update = req.body;
  if (typeof update === 'string') {
    try {
      update = JSON.parse(update);
    } catch (err) {
      res.status(400).json({ ok: false, error: 'bad json' });
      return;
    }
  }
  if (!update || typeof update !== 'object') {
    res.status(200).json({ ok: true });
    return;
  }

  try {
    if (update.callback_query) {
      await answerCallback(update.callback_query);
      res.status(200).json({ ok: true });
      return;
    }

    const message = update.message || update.edited_message;
    if (!message || !message.chat) {
      res.status(200).json({ ok: true });
      return;
    }

    const chatId = message.chat.id;
    const text = String(message.text || '').trim();
    const keyboard = mainKeyboard();

    if (message.web_app_data) {
      await callBot('sendMessage', {
        chat_id: chatId,
        text: 'Результат получен: ' + String(message.web_app_data.data || '').slice(0, 500),
        reply_markup: keyboard
      });
    } else if (!text) {
      res.status(200).json({ ok: true });
      return;
    } else if (/^\/(start|app)(@\w+)?(\s|$)/i.test(text)) {
      await callBot('sendMessage', {
        chat_id: chatId,
        text: GREETING,
        reply_markup: keyboard,
        disable_web_page_preview: true
      });
    } else if (/^\/help(@\w+)?(\s|$)/i.test(text)) {
      await callBot('sendMessage', {
        chat_id: chatId,
        text: HELP,
        reply_markup: keyboard,
        disable_web_page_preview: true
      });
    } else {
      await callBot('sendMessage', {
        chat_id: chatId,
        text: 'Тренажёр открывается кнопкой ниже — или кнопкой «Train» в поле ввода.',
        reply_markup: keyboard
      });
    }
  } catch (err) {
    res.status(200).json({ ok: false, error: err && err.message ? err.message : String(err) });
    return;
  }

  res.status(200).json({ ok: true });
};
