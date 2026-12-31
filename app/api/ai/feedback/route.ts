import {
  buildSandwichFeedbackPrompt,
  type ContextDataForAI,
  type StudentDataForAI,
} from "@/lib/ai-assistant";

export const maxDuration = 30;

const PRIMARY_GEMINI_MODEL =
  (process.env.GEMINI_MODEL || "").trim() || "gemini-3.8-flash";

const GEMINI_WATERFALL = [
  { model: PRIMARY_GEMINI_MODEL, timeoutMs: 15000 },
  { model: "gemini-3.6-flash", timeoutMs: 12000 },
  { model: "gemini-3.5-flash-lite", timeoutMs: 8000 },
].filter((item, idx, arr) => arr.findIndex((x) => x.model === item.model) === idx);

function isFatalStatus(status: number): boolean {
  return status === 400 || status === 401 || status === 403;
}

export async function POST(req: Request) {
  try {
    const body = (await req.json().catch(() => ({}))) as {
      student?: StudentDataForAI;
      context?: ContextDataForAI;
      tone?: "encouraging" | "academic" | "short";
      apiKey?: string;
    };

    const { student, context, tone = "encouraging", apiKey } = body;
    if (!student || !context) {
      return Response.json(
        { error: "Thiếu dữ liệu học sinh hoặc ngữ cảnh lớp học." },
        { status: 400 }
      );
    }

    const key =
      (typeof apiKey === "string" && apiKey.trim()) ||
      process.env.GEMINI_API_KEY?.trim() ||
      "";
    if (!key) {
      return Response.json(
        { error: "NO_API_KEY", message: "Chưa cấu hình Gemini API Key." },
        { status: 401 }
      );
    }

    const prompt = buildSandwichFeedbackPrompt(student, context, tone);
    let lastError = "Không thể kết nối Gemini AI.";

    for (const candidate of GEMINI_WATERFALL) {
      const controller = new AbortController();
      const timer = setTimeout(
        () => controller.abort(new Error(`Timeout sau ${candidate.timeoutMs}ms`)),
        candidate.timeoutMs
      );
      try {
        const generationConfig: Record<string, unknown> = {
          maxOutputTokens: 512,
        };
        if (!candidate.model.startsWith("gemini-3")) {
          generationConfig.temperature = 0.7;
        }

        const response = await fetch(
          `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(
            candidate.model
          )}:generateContent`,
          {
            method: "POST",
            headers: {
              "Content-Type": "application/json",
              "x-goog-api-key": key,
            },
            body: JSON.stringify({
              contents: [{ parts: [{ text: prompt }] }],
              generationConfig,
            }),
            signal: controller.signal,
          }
        );

        if (!response.ok) {
          const errBody = await response.json().catch(() => ({}));
          lastError =
            errBody?.error?.message || `Gemini HTTP ${response.status}`;
          if (isFatalStatus(response.status)) {
            return Response.json(
              { error: lastError },
              { status: response.status }
            );
          }
          continue;
        }

        const data = (await response.json()) as {
          candidates?: Array<{
            content?: {
              parts?: Array<{ text?: string; thought?: boolean }>;
            };
          }>;
        };
        const generatedText = (data?.candidates?.[0]?.content?.parts || [])
          .filter((p) => !p.thought && typeof p.text === "string")
          .map((p) => p.text)
          .join("")
          .trim();

        if (generatedText) {
          return Response.json(
            { text: generatedText, source: "gemini", model: candidate.model },
            {
              status: 200,
              headers: { "Cache-Control": "no-store" },
            }
          );
        }
      } catch (err) {
        lastError = err instanceof Error ? err.message : String(err);
      } finally {
        clearTimeout(timer);
      }
    }

    return Response.json({ error: lastError }, { status: 502 });
  } catch (err) {
    return Response.json(
      { error: err instanceof Error ? err.message : "Lỗi máy chủ nội bộ." },
      { status: 500 }
    );
  }
}
