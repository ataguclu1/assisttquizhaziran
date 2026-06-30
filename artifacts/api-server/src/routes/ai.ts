import { Router } from "express";
import { requireAuth } from "../middlewares/auth";
import { openai } from "@workspace/integrations-openai-ai-server";
import { db } from "@workspace/db";
import { sql } from "drizzle-orm";

const router = Router();

router.post("/generate-quiz", requireAuth, async (req, res) => {
  if (!openai) {
    res.status(503).json({ error: "AI özelliği bu sunucuda yapılandırılmamış. OPENAI_API_KEY env değişkenini ayarlayın." });
    return;
  }

  const { topic, count = 10 } = req.body as { topic: string; count?: number };

  if (!topic || !topic.trim()) {
    res.status(400).json({ error: "Konu girilmesi zorunludur." });
    return;
  }

  const n = Math.max(3, Math.min(20, Number(count) || 10));

  const systemPrompt = `Sen bir quiz sorusu üretecisisin. Verilen konuda çoktan seçmeli sorular oluşturuyorsun.
Yanıt olarak YALNIZCA geçerli bir JSON dizisi döndür, başka hiçbir şey yazma.
Her soru şu formatta olacak:
{
  "text": "Soru metni burada",
  "time": 25,
  "pts": "standard",
  "answers": [
    {"text": "A şıkkı", "correct": false},
    {"text": "B şıkkı", "correct": true},
    {"text": "C şıkkı", "correct": false},
    {"text": "D şıkkı", "correct": false}
  ]
}
Kurallar:
- Her soruda tam olarak 4 şık olacak
- Tam olarak 1 şık correct:true olacak
- time değeri 15-30 arasında olacak (saniye)
- pts değeri "standard", "double" veya "none" olacak
- Sorular Türkçe olacak
- Bilimsel/eğitici içerik olacak`;

  try {
    const response = await openai.chat.completions.create({
      model: "gpt-4o-mini",
      max_completion_tokens: 4096,
      messages: [
        { role: "system", content: systemPrompt },
        { role: "user", content: `"${topic.trim()}" konusunda ${n} adet soru üret.` },
      ],
    });

    const raw = response.choices[0]?.message?.content ?? "[]";
    const jsonMatch = raw.match(/\[[\s\S]*\]/);
    if (!jsonMatch) {
      res.status(500).json({ error: "AI yanıtı ayrıştırılamadı." });
      return;
    }
    const questions = JSON.parse(jsonMatch[0]);
    res.json({ questions });
  } catch (e: unknown) {
    const msg = e instanceof Error ? e.message : "Bilinmeyen hata";
    res.status(500).json({ error: "AI hatası: " + msg });
  }
});

router.post("/chat", requireAuth, async (req, res) => {
  const { message } = req.body as { message: string };

  if (!message || !message.trim()) {
    res.status(400).json({ error: "Mesaj boş olamaz." });
    return;
  }

  let dbContext = "";
  try {
    const sessions = await db.execute(sql`
      SELECT
        COUNT(*)::int as total_sessions,
        COALESCE(SUM(player_count), 0)::int as total_players,
        COALESCE(SUM(question_count), 0)::int as total_questions_played,
        COALESCE(AVG(player_count), 0)::float as avg_players_per_session
      FROM game_sessions
    `);

    const hostStats = await db.execute(sql`
      SELECT host_sicil, COUNT(*)::int as session_count
      FROM game_sessions
      WHERE host_sicil IS NOT NULL
      GROUP BY host_sicil
      ORDER BY session_count DESC
      LIMIT 5
    `);

    const recentSessions = await db.execute(sql`
      SELECT pin, title, host_sicil, player_count, question_count, started_at
      FROM game_sessions
      ORDER BY started_at DESC
      LIMIT 10
    `);

    const questionStats = await db.execute(sql`
      SELECT
        gs.pin,
        q.question_text,
        q.wrong_count,
        q.total_answers
      FROM game_sessions gs,
      LATERAL (
        SELECT
          (q_data->>'text') as question_text,
          COUNT(*) FILTER (WHERE pa->>'correct' = 'false') as wrong_count,
          COUNT(*) as total_answers
        FROM jsonb_array_elements(gs.results->'playerAnswers') pa,
             jsonb_array_elements(gs.questions) q_data
        GROUP BY q_data->>'text'
        ORDER BY wrong_count DESC
        LIMIT 3
      ) q
      LIMIT 20
    `).catch(() => ({ rows: [] }));

    dbContext = `
VERİTABANI VERİLERİ:
Genel istatistikler: ${JSON.stringify(sessions.rows[0] ?? {})}
En çok oturum açan kullanıcılar: ${JSON.stringify(hostStats.rows)}
Son 10 oturum: ${JSON.stringify(recentSessions.rows)}
Soru hatası istatistikleri: ${JSON.stringify((questionStats as { rows: unknown[] }).rows)}
`;
  } catch {
    dbContext = "Not: Veritabanı verileri şu an mevcut değil.";
  }

  const systemPrompt = `Sen AssisTT Quiz Time platformunun AI asistanısın. 
Yöneticilere quiz oluşturma ve analitik konularda yardım ediyorsun.
Türkçe yanıt veriyorsun, kısa ve net oluyorsun.
${dbContext}`;

  if (!openai) {
    res.status(503).json({ error: "AI özelliği bu sunucuda yapılandırılmamış. OPENAI_API_KEY env değişkenini ayarlayın." });
    return;
  }

  try {
    const response = await openai.chat.completions.create({
      model: "gpt-4o-mini",
      max_completion_tokens: 1024,
      messages: [
        { role: "system", content: systemPrompt },
        { role: "user", content: message.trim() },
      ],
    });

    const reply = response.choices[0]?.message?.content ?? "Yanıt alınamadı.";
    res.json({ reply });
  } catch (e: unknown) {
    const msg = e instanceof Error ? e.message : "Bilinmeyen hata";
    res.status(500).json({ error: "AI hatası: " + msg });
  }
});

export default router;
