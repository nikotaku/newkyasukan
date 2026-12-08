// AIでJSONを作る（LINE AI受付）。Google AI（Gemini）の鍵があれば Gemini（JSONモード）、
// 混んでいる・使えないときや鍵が無いときは ANTHROPIC_API_KEY の Claude。generate-cast-content の文章づくりと同じ順番。
// deno-lint-ignore-file no-explicit-any
type Rpc = { rpc: (name: string) => PromiseLike<{ data: any; error: { message: string } | null }> };

async function loadGeminiKey(sb: Rpc) {
  const fromEnv = Deno.env.get("GEMINI_API_KEY") || Deno.env.get("GOOGLE_API_KEY");
  if (fromEnv) return fromEnv;
  try {
    const { data, error } = await sb.rpc("get_gemini_api_key");
    if (error) throw new Error(error.message);
    return typeof data === "string" ? data.trim() : "";
  } catch (err) {
    console.error("get_gemini_api_key", err instanceof Error ? err.message : String(err));
    return "";
  }
}

// AIが混んでいる・時間切れなど、少しあけて呼び直せば通るかもしれない失敗（鍵・残高の問題は含めない）
export class AiUnavailableError extends Error {
  transient: boolean;
  constructor(message: string, transient: boolean) {
    super(message);
    this.name = "AiUnavailableError";
    this.transient = transient;
  }
}

/** Gemini の失敗の記録（「モデル: 503」「モデル: The signal has been aborted」など）に、待てば直りそうなものがあるか */
export function hasTransientAiFailure(errors: string[]) {
  return errors.some((e) => {
    const reason = e.slice(e.indexOf(":") + 1).trim();
    if (/^(429|5\d\d)\b/.test(reason)) return true;
    if (/^\d{3}\b/.test(reason)) return false; // 400・401・403 などは鍵や指定の問題
    return true; // 時間切れ・通信の失敗・空の返事
  });
}

const GEMINI_MODELS = () => [Deno.env.get("GEMINI_MODEL"), "gemini-flash-latest", "gemini-flash-lite-latest", "gemini-3.8-flash"]
  .filter((model, index, list): model is string => Boolean(model) && list.indexOf(model) === index);

export async function generateJson(sb: Rpc, system: string, user: string): Promise<string> {
  const errors: string[] = [];
  const geminiKey = await loadGeminiKey(sb);
  if (geminiKey) {
    for (const model of GEMINI_MODELS()) {
      const response = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`, {
        signal: AbortSignal.timeout(25_000),
        method: "POST",
        headers: { "x-goog-api-key": geminiKey, "Content-Type": "application/json" },
        body: JSON.stringify({
          systemInstruction: { parts: [{ text: system }] },
          contents: [{ role: "user", parts: [{ text: user }] }],
          generationConfig: { maxOutputTokens: 4096, temperature: 0.4, responseMimeType: "application/json" },
        }),
      }).catch((err) => {
        errors.push(`${model}: ${err instanceof Error ? err.message : "network"}`);
        return null;
      });
      if (!response) continue;
      if (response.ok) {
        const data = await response.json();
        const parts = data?.candidates?.[0]?.content?.parts;
        const text = Array.isArray(parts) ? parts.filter((p: any) => !p?.thought).map((p: any) => p?.text ?? "").join("").trim() : "";
        if (text) return text;
        errors.push(`${model}: empty`);
        continue;
      }
      errors.push(`${model}: ${response.status}`);
      await response.text().catch(() => "");
      if ([400, 401, 403].includes(response.status)) break; // 鍵の問題。Claude を試す
    }
  }
  const transient = hasTransientAiFailure(errors);
  const anthropicKey = Deno.env.get("ANTHROPIC_API_KEY");
  if (!anthropicKey) throw new AiUnavailableError(`AIを呼べませんでした（${errors.join(" / ") || "APIキーが未設定"}）`, transient);
  const response = await fetch("https://api.anthropic.com/v1/messages", {
    method: "POST",
    headers: { "x-api-key": anthropicKey, "anthropic-version": "2023-06-01", "Content-Type": "application/json" },
    body: JSON.stringify({ model: "claude-sonnet-5-5", max_tokens: 1500, system, messages: [{ role: "user", content: user }] }),
    signal: AbortSignal.timeout(60_000),
  }).catch((err) => {
    const reason = err instanceof Error ? err.message : "network";
    throw new AiUnavailableError(`AIを呼べませんでした（${[...errors, `claude: ${reason}`].join(" / ")}）`, true);
  });
  if (!response.ok) {
    const detail = await response.text().catch(() => "");
    // Claude が混んでいるときも、Gemini が混んでいるだけのときも、少しあけて呼び直す（Claude の残高切れは Gemini 次第）
    throw new AiUnavailableError(
      `AIを呼べませんでした（${[...errors, `claude: ${response.status} ${detail.slice(0, 120)}`].join(" / ")}）`,
      transient || response.status === 429 || response.status >= 500,
    );
  }
  const body = await response.json() as { content?: Array<{ type: string; text?: string }> };
  return (body.content ?? []).filter((c) => c.type === "text").map((c) => c.text ?? "").join("").trim();
}
