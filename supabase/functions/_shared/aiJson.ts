// AIでJSONを作る（LINE AI受付）。まず ANTHROPIC_API_KEY の Claude、使えない（混雑・断られた・残高切れ）ときや
// 鍵が無いときは Google AI（Gemini、JSONモード）。2026-12-08 までは Gemini が先だったが、無料枠の Gemini はすぐ混んで 503 になるため入れ替えた。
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

/** 失敗の記録（「モデル: 503」「モデル: The signal has been aborted」など）に、待てば直りそうなものがあるか */
export function hasTransientAiFailure(errors: string[]) {
  return errors.some((e) => {
    const reason = e.slice(e.indexOf(":") + 1).trim();
    if (/^(429|5\d\d)\b/.test(reason)) return true;
    if (/^\d{3}\b/.test(reason)) return false; // 400・401・403 などは鍵や指定の問題
    return true; // 時間切れ・通信の失敗・空の返事・途中で切れた返事
  });
}

/** どのAIが返事を作ったか・使ったトークン（試運転の表示とログ用） */
export type AiMeta = { provider?: string; inputTokens?: number; outputTokens?: number; cacheReadTokens?: number };

/** 呼び方の調整（電話のAI受付は待たせられないので短く切る・同じ指示をキャッシュする） */
export type AiOptions = {
  claudeTimeoutMs?: number;
  geminiTimeoutMs?: number;
  /** Gemini を何モデルまで試すか */
  geminiModels?: number;
  /** system を Claude のキャッシュに乗せる（同じ system で何度も呼ぶとき） */
  cacheSystem?: boolean;
  /** Claude のモデル（無ければ ANTHROPIC_MODEL → claude-sonnet-5-5） */
  model?: string | null;
};

const CLAUDE_MODEL = () => Deno.env.get("ANTHROPIC_MODEL") || "claude-sonnet-5-5";

const GEMINI_MODELS = () => [Deno.env.get("GEMINI_MODEL"), "gemini-flash-latest", "gemini-flash-lite-latest", "gemini-3.8-flash"]
  .filter((model, index, list): model is string => Boolean(model) && list.indexOf(model) === index);

/** Claude で作る。作れなければ errors に理由を足して null */
async function claudeJson(key: string, system: string, user: string, errors: string[], meta?: AiMeta, options: AiOptions = {}) {
  const model = options.model || CLAUDE_MODEL();
  const response = await fetch("https://api.anthropic.com/v1/messages", {
    method: "POST",
    headers: {
      "x-api-key": key,
      "anthropic-version": "2023-06-01",
      // 安全のための判定で断られたら、Anthropic 側で別のモデルが同じ依頼を答え直す
      "anthropic-beta": "server-side-fallback-2026-07-01",
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      model,
      // 考える分も max_tokens に入るので余裕を持たせる（使った分だけの料金）
      max_tokens: 8000,
      // 受付の返事は短い会話なので考える量は少なめ（速く・安く）
      output_config: { effort: "low" },
      fallbacks: "default",
      system: options.cacheSystem ? [{ type: "text", text: system, cache_control: { type: "ephemeral" } }] : system,
      messages: [{ role: "user", content: user }],
    }),
    signal: AbortSignal.timeout(options.claudeTimeoutMs ?? 45_000),
  }).catch((err) => {
    errors.push(`claude: ${err instanceof Error ? err.message : "network"}`);
    return null;
  });
  if (!response) return null;
  if (!response.ok) {
    const detail = await response.text().catch(() => "");
    errors.push(`claude: ${response.status} ${detail.slice(0, 160)}`);
    return null;
  }
  const body = await response.json() as {
    model?: string;
    stop_reason?: string;
    content?: Array<{ type: string; text?: string }>;
    usage?: { input_tokens?: number; output_tokens?: number; cache_read_input_tokens?: number };
  };
  const text = (body.content ?? []).filter((c) => c.type === "text").map((c) => c.text ?? "").join("").trim();
  // 断られた（refusal）・途中で切れた（max_tokens）・空の返事は使わない
  if (!text || (body.stop_reason && !["end_turn", "stop_sequence"].includes(body.stop_reason))) {
    errors.push(`claude: ${body.stop_reason ?? "empty"}`);
    return null;
  }
  if (meta) {
    meta.provider = body.model ?? model;
    meta.inputTokens = body.usage?.input_tokens;
    meta.outputTokens = body.usage?.output_tokens;
    meta.cacheReadTokens = body.usage?.cache_read_input_tokens;
  }
  return text;
}

export async function generateJson(sb: Rpc, system: string, user: string, meta?: AiMeta, options: AiOptions = {}): Promise<string> {
  const errors: string[] = [];
  const anthropicKey = Deno.env.get("ANTHROPIC_API_KEY");
  if (anthropicKey) {
    const text = await claudeJson(anthropicKey, system, user, errors, meta, options);
    if (text) return text;
  }
  const geminiKey = await loadGeminiKey(sb);
  if (geminiKey) {
    for (const model of GEMINI_MODELS().slice(0, options.geminiModels ?? 99)) {
      const response = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`, {
        signal: AbortSignal.timeout(options.geminiTimeoutMs ?? 25_000),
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
        if (text) {
          if (meta) {
            meta.provider = model;
            meta.inputTokens = data?.usageMetadata?.promptTokenCount;
            meta.outputTokens = data?.usageMetadata?.candidatesTokenCount;
          }
          return text;
        }
        errors.push(`${model}: empty`);
        continue;
      }
      errors.push(`${model}: ${response.status}`);
      await response.text().catch(() => "");
      if ([400, 401, 403].includes(response.status)) break; // 鍵の問題。ほかのモデルでも同じ
    }
  }
  if (!anthropicKey && !geminiKey) throw new AiUnavailableError("AIを呼べませんでした（APIキーが未設定）", false);
  // Claude も Gemini も混んでいる・時間切れなら、少しあけて呼び直す（鍵・残高の問題だけなら呼び直さない）
  throw new AiUnavailableError(`AIを呼べませんでした（${errors.join(" / ")}）`, hasTransientAiFailure(errors));
}
