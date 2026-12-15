import express from "express";

const app = express();
app.use(express.json({ limit: "12mb" }));
app.use(express.static("public"));

const PORT = process.env.PORT || 3000;
const API_KEY = process.env.ANTHROPIC_API_KEY;
const MODEL = process.env.CLAUDE_MODEL || "claude-sonnet-4-5";
const ACCESS_CODE = process.env.ACCESS_CODE;
const hits = new Map();
function limiter(req, res, next) {
  if (ACCESS_CODE && req.get("x-access-code") !== ACCESS_CODE) return res.status(401).json({ error: "Неверный код доступа." });
  const ip = req.ip, now = Date.now();
  const arr = (hits.get(ip) || []).filter(t => now - t < 60_000);
  if (arr.length >= 6) return res.status(429).json({ error: "Слишком много запросов. Подожди минуту." });
  arr.push(now); hits.set(ip, arr);
  next();
}
app.set("trust proxy", 1);

app.post("/api/analyze", limiter, async (req, res) => {
  try {
    if (!API_KEY) return res.status(500).json({ error: "На сервере не настроен ANTHROPIC_API_KEY." });
    const { image, market, asset, timeframe } = req.body || {};
    if (!image || typeof image !== "string") return res.status(400).json({ error: "Не получено изображение графика." });
    if (image.length > 10_000_000) return res.status(413).json({ error: "Изображение слишком большое." });

    const prompt = `Ты анализируешь СКРИНШОТ торгового графика, а не получаешь реальные рыночные данные.
Рынок: ${String(market || "не указан")}. Актив: ${String(asset || "не указан")}. Таймфрейм: ${String(timeframe || "не указан")}.
Определи, можно ли достаточно ясно увидеть график, свечи и их последовательность.
Оцени только видимую структуру: направление последних свечей, возможный тренд/флэт, видимые уровни поддержки/сопротивления и свечные формации.
Не придумывай цены, индикаторы или данные, которых на изображении нет. Если график обрезан, свечей мало, изображение нечёткое, масштаб неясен или сигналы противоречивы — signal должен быть WAIT.
Не обещай прибыль. Не называй confidence вероятностью выигрыша. Это визуальное мнение по одному кадру, оно может быть ошибочным.
Верни ТОЛЬКО корректный JSON без markdown:
{"signal":"UP|DOWN|WAIT","confidence":0-100,"trend":"...","candles":"...","levels":"...","reason":"...","limitations":"..."}
Ставь UP или DOWN только если видимый график достаточно читаем и есть несколько согласующихся признаков; иначе WAIT.`;

    const apiResponse = await fetch("https://api.anthropic.com/v1/messages", {
      method: "POST",
      headers: {
        "x-api-key": API_KEY,
        "anthropic-version": "2023-06-01",
        "content-type": "application/json"
      },
      body: JSON.stringify({
        model: MODEL,
        max_tokens: 700,
        messages: [{
          role: "user",
          content: [
            { type: "image", source: { type: "base64", media_type: "image/jpeg", data: image } },
            { type: "text", text: prompt }
          ]
        }]
      })
    });

    const data = await apiResponse.json();
    if (!apiResponse.ok) {
      return res.status(apiResponse.status).json({ error: data?.error?.message || "Ошибка Anthropic API." });
    }
    const text = (data.content || []).filter(x => x.type === "text").map(x => x.text).join("\n");
    const match = text.match(/\{[\s\S]*\}/);
    if (!match) return res.status(502).json({ error: "Claude вернул ответ, который не удалось прочитать как JSON." });
    let parsed;
    try { parsed = JSON.parse(match[0]); } catch { return res.status(502).json({ error: "Некорректный JSON от Claude." }); }
    const signal = ["UP", "DOWN", "WAIT"].includes(parsed.signal) ? parsed.signal : "WAIT";
    const confidence = Number.isFinite(Number(parsed.confidence)) ? Math.max(0, Math.min(100, Number(parsed.confidence))) : null;
    const analysis = [
      parsed.reason || "",
      parsed.trend ? "Тренд: " + parsed.trend : "",
      parsed.candles ? "Свечи: " + parsed.candles : "",
      parsed.levels ? "Уровни: " + parsed.levels : "",
      parsed.limitations ? "Ограничения: " + parsed.limitations : ""
    ].filter(Boolean).join(" ");
    res.json({ signal, confidence, analysis });
  } catch (err) {
    res.status(500).json({ error: "Внутренняя ошибка сервера: " + err.message });
  }
});

app.listen(PORT, () => console.log(`AI TRADER PRO running on port ${PORT}`));
