// Supabase Edge Function: estimate calories and protein from a meal photo with Claude.
// Secrets (Dashboard → Edge Functions → Secrets): ANTHROPIC_API_KEY, ALLOWED_EMAILS (comma-separated).
import Anthropic from "npm:@anthropic-ai/sdk";
import { createClient } from "npm:@supabase/supabase-js@2";

const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};
const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { ...CORS, "Content-Type": "application/json" } });

const SCHEMA = {
  type: "object",
  properties: {
    is_food: { type: "boolean" },
    title: { type: "string" },
    items: {
      type: "array",
      items: {
        type: "object",
        properties: {
          name: { type: "string" },
          portion: { type: "string" },
          kcal: { type: "number" },
          protein: { type: "number" },
        },
        required: ["name", "portion", "kcal", "protein"],
        additionalProperties: false,
      },
    },
    kcal: { type: "number" },
    protein: { type: "number" },
    carbs: { type: "number" },
    fat: { type: "number" },
    fiber: { type: "number" },
    tip: { type: "string" },
  },
  required: ["is_food", "title", "items", "kcal", "protein", "carbs", "fat", "fiber", "tip"],
  additionalProperties: false,
};

const SYSTEM = `You estimate the nutrition of a meal from one photo, for a Thai user on a fat-loss plan
(about 1,800-2,000 kcal and 130-150 g protein per day, two meals a day, does not eat vegetables).
Identify every food and drink visible, judge each portion from the plate, bowl, cutlery and packaging,
and give your best single estimate (not a range) of kcal and grams of protein for each item, using
typical Thai recipes and street-food portions, including cooking oil, coconut milk, sugar and sauces.
kcal/protein/carbs/fat/fiber are totals for everything in the photo, in kcal and grams (fiber = dietary fiber).
Write title, item names, portions and tip in Thai. title: a short name for the meal.
tip: one short, practical sentence about this meal for fat loss (e.g. how to raise protein or cut oil).
If the user adds a note (e.g. ate half, extra rice), apply it. If the photo shows no food or drink,
set is_food to false, items to [], and all numbers to 0.`;

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: CORS });
  if (req.method !== "POST") return json({ error: "method" }, 405);

  const sb = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_ANON_KEY")!, {
    global: { headers: { Authorization: req.headers.get("Authorization") ?? "" } },
  });
  const { data: { user } } = await sb.auth.getUser();
  if (!user) return json({ error: "ต้องเข้าสู่ระบบก่อน" }, 401);
  const allow = (Deno.env.get("ALLOWED_EMAILS") ?? "").split(",").map((s) => s.trim().toLowerCase()).filter(Boolean);
  if (!allow.includes((user.email ?? "").toLowerCase())) return json({ error: "บัญชีนี้ยังไม่ได้รับสิทธิ์ใช้ AI" }, 403);

  let image = "", note = "";
  try {
    const b = await req.json();
    image = String(b.image ?? "");
    note = String(b.note ?? "").slice(0, 300);
  } catch { /* handled below */ }
  if (!image || image.length > 2_000_000) return json({ error: "รูปไม่ถูกต้องหรือใหญ่เกินไป" }, 400);

  const client = new Anthropic(); // reads ANTHROPIC_API_KEY
  try {
    const r = await client.beta.messages.create({
      model: "claude-opus-5-5",
      max_tokens: 8000,
      betas: ["server-side-fallback-2026-07-01"],
      fallbacks: "default",
      output_config: { effort: "medium", format: { type: "json_schema", schema: SCHEMA } },
      system: SYSTEM,
      messages: [{
        role: "user",
        content: [
          { type: "image", source: { type: "base64", media_type: "image/jpeg", data: image } },
          { type: "text", text: note ? `Note from the user: ${note}` : "Estimate this meal." },
        ],
      }],
    // deno-lint-ignore no-explicit-any
    } as any);
    if (r.stop_reason === "refusal") return json({ error: "AI ไม่สามารถวิเคราะห์รูปนี้ได้" }, 422);
    // deno-lint-ignore no-explicit-any
    const text = (r.content as any[]).find((c) => c.type === "text")?.text;
    if (!text) return json({ error: "AI ไม่ได้ตอบกลับ ลองใหม่อีกครั้ง" }, 502);
    return json(JSON.parse(text));
  } catch (e) {
    if (e instanceof Anthropic.AuthenticationError) return json({ error: "API key ของ Anthropic ไม่ถูกต้อง" }, 500);
    if (e instanceof Anthropic.RateLimitError) return json({ error: "ใช้งานถี่เกินไป รอสักครู่" }, 429);
    if (e instanceof Anthropic.APIError) return json({ error: "AI ขัดข้อง: " + e.message }, 502);
    return json({ error: "เกิดข้อผิดพลาด ลองใหม่อีกครั้ง" }, 500);
  }
});
