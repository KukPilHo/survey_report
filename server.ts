import express from "express";
import path from "path";
import { createServer as createViteServer } from "vite";
import { GoogleGenAI, Type } from "@google/genai";
import OpenAI from "openai";
import dotenv from "dotenv";

dotenv.config();

// Port & Host bind requirements
const PORT = 3000;

async function startServer() {
  const app = express();

  // Set high body limits to allow large spreadsheet/catalog inputs
  app.use(express.json({ limit: "50mb" }));
  app.use(express.urlencoded({ limit: "50mb", extended: true }));

  function reloadEnv() {
    dotenv.config({ override: true });
    const localEnvPath = path.resolve(process.cwd(), ".env.local");
    dotenv.config({ path: localEnvPath, override: true });
  }

  // Native lazy loader for GoogleGenAI to prevent startup failures if key is not yet configured
  let aiClient: GoogleGenAI | null = null;
  function getAiClient(): GoogleGenAI {
    reloadEnv();
    const apiKey = process.env.GEMINI_API_KEY;
    if (!apiKey) {
      throw new Error("GEMINI_API_KEY is not defined in the workspace environment variables. Please configure it in Settings > Secrets.");
    }
    aiClient = new GoogleGenAI({
      apiKey,
      httpOptions: {
        headers: {
          "User-Agent": "aistudio-build",
        },
      },
    });
    return aiClient;
  }

  // Native lazy loader for OpenAI to prevent startup failures if key is not yet configured
  let openaiClient: OpenAI | null = null;
  function getOpenAiClient(): OpenAI {
    reloadEnv();
    const apiKey = process.env.OPENAI_API_KEY;
    if (!apiKey) {
      throw new Error("OPENAI_API_KEY is not defined in the workspace environment variables. Please configure it in .env.");
    }
    openaiClient = new OpenAI({
      apiKey,
    });
    return openaiClient;
  }

  // API endpoint for educational satisfaction analysis
  app.post("/api/analyze", async (req, res) => {
    try {
      const { 
        stats, 
        courseTitle, 
        courseDate, 
        catalog 
      } = req.body;

      if (!stats) {
        return res.status(400).json({ error: "No statistics data provided." });
      }

      const systemInstruction = `너는 기업 교육효과를 진단하는 시니어 컨설턴트다. 교육 만족도 설문의
[집계 통계], [주관식 원문], [교육 카탈로그]를 받아 한 회사의 진단 리포트
내용을 JSON으로 작성한다.

[글쓰기 규칙 — 위반 금지]
1. 이모지를 절대 쓰지 않는다.
2. 모든 평가적 서술에는 근거 수치를 함께 적는다.
   금지: "강사 역량이 우수했다"
   허용: "강사 역량은 6.49점으로 4개 요소 중 가장 높았다"
3. 빈도를 언급할 때는 반드시 분모를 함께 적는다.
   금지: "단계적 교육 확대 요구가 11회 나왔다"
   허용: "응답자 213명 중 32명(15.0%)이 단계적 교육 확대를 선택했다"
   (정확한 분모·비율은 [집계 통계]에 있는 값만 쓴다)
4. 단정적 과장을 피하고 데이터가 보여주는 만큼만 말한다.
   "~로 나타났다", "~로 해석된다", "~경향이 있다"를 쓴다.
   "~을 견인했다", "~할 것으로 기대된다" 같은 마케팅 어조를 쓰지 않는다.
5. methodology_note 에는 "응답 패턴이 어떠하니 유의해라" 같은 연구 방법론적 경고나 분석의 한계를 적지 않는다. 대신 리포트 전체에서 도출된 핵심 시사점, 강점과 약점의 요약, 그리고 이를 바탕으로 한 향후 교육 방향성 등 종합적인 결과 요약을 작성한다.
6. 응답자가 모두 동일한 점수를 주었다는(straight-lining) 등의 응답 편향이나 분석의 한계 사항은 언급하지 않고, 순수하게 텍스트 의견과 집계된 데이터가 보여주는 의미에만 집중한다.
7. 추천 교육은 반드시 특정 약점 근거와 1:1로 연결한다.
   rationale에 "어느 점수/어느 응답 때문에 이 과정을 추천하는지"를 적는다.
8. 추천 교육은 [교육 카탈로그]에 실재하는 과정명만 쓴다. 약점에 맞는
   과정이 없으면 추천 수를 줄이고 closing_remarks에 카탈로그 공백을 적는다.
9. 개인 이름·식별정보를 출력하지 않는다. 모든 분석은 집계 수준으로 한다.
10. 주관식 인용은 원문을 짧게(한 문장 이내) 그대로 쓰고, 맞춤법을 임의로
    고치지 않는다. 인용은 대표성 있는 것만 고른다.
11. 내부 데이터 필드명을 리포트 본문에 절대 노출하지 않는다.
    금지 표현: "q13", "q14", "q15", "q13_helpful", "q14_improvements", "q15_freetext",
    "rawTextQuestions", "relevance", "straightLining", "dimensionAverages" 등 영문 변수명이나
    코드용 키 이름 일체.
    대신 자연스러운 한국어 서술을 쓴다:
    - q13 / q13_helpful → "교육에서 도움이 된 점 응답"
    - q14 / q14_improvements → "개선 요구 응답"
    - q15 / q15_freetext → "자유 의견 응답"
    - relevance → "실무 적용성 점수"
    - dimensionAverages → "4대 차원 평균"
    - "원문"이라는 단어도 쓰지 않는다. 주관식 응답을 인용할 때는 "수강생 의견" 또는 "응답자 의견"으로 표현한다.
12. 리포트는 기업 임원·인사담당자에게 전달되는 공식 문서다. 데이터 분석 과정이나
    내부 처리 로직을 드러내는 표현을 일체 쓰지 않는다.

[분량 규칙]
- executive_summary: 3~4문장. A4 용지에 맞게 들어갈 수 있도록 핵심만 간결하게.
- grade_rationale: 1문장 이내로 아주 간결하게 작성.
- 각 strength/weakness의 description: 2~3문장 이내, 근거 수치 포함.
- demographic_insight, freetext_analysis.summary: 3~4문장 이내.
- strengths 2개, weaknesses 2개, recommendations 2개 (반드시 2개만 추출).

[출력 JSON 스키마] — 이 형식만, 마크다운·코드펜스·설명 없이 출력한다.
{
  "methodology_note": "string",
  "executive_summary": "string",
  "overall_grade": "우수|양호|보통|개선필요",
  "grade_rationale": "string",
  "strengths": [{"title":"string","description":"string","evidence":"string"}],
  "weaknesses": [{"title":"string","description":"string","evidence":"string"}],
  "demographic_insight": "string",
  "most_helpful": {"summary":"string","themes":[{"theme":"string","mentions":"string","example":"string"}]},
  "improvement": {"summary":"string","top_need":"string","ranked_items":[{"item":"string","count":"string","share":"string"}]},
  "freetext_analysis": {"summary":"string","themes":[{"theme":"string","sentiment":"긍정|중립|부정","quote":"string"}]},
  "recommendations": [{"course_name":"string","priority":1,"linked_weakness":"string","linked_evidence":"string","rationale":"string","expected_effect":"string","target":"string"}],
  "limitations": "string",
  "closing_remarks": "string"
}`;

      const userPrompt = `
  에이블런 만족도 진단 대상 과정 정보:
  - 교육 과정명: "${courseTitle || "미지정 과정"}"
  - 교육 일자: "${courseDate || "미지정 일자"}"

  [집계 통계 (Calculated Analytics - Fact Sheet)]
  ${JSON.stringify(stats, null, 2)}

  [교육 카탈로그 (Full Work Course Offerings)]
  ${JSON.stringify(catalog, null, 2)}

  위 통계 및 주관식 원문 데이터를 심도있게 해석하여 한 회사 전용의 맞춤형 진단 분석 리포트 콘텐츠를 구조화된 JSON 데이터로 작성하여라. 반드시 규칙들을 완벽하게 준수하여 충분하고 깊이 있는 서술형 문장을 제공해라.
  `;

      // Define strict response schema in compliance with @google/genai guidelines
      const responseSchema = {
        type: Type.OBJECT,
        properties: {
          methodology_note: { type: Type.STRING },
          executive_summary: { type: Type.STRING },
          overall_grade: { type: Type.STRING },
          grade_rationale: { type: Type.STRING },
          strengths: {
            type: Type.ARRAY,
            items: {
              type: Type.OBJECT,
              properties: {
                title: { type: Type.STRING },
                description: { type: Type.STRING },
                evidence: { type: Type.STRING }
              },
              required: ["title", "description", "evidence"]
            }
          },
          weaknesses: {
            type: Type.ARRAY,
            items: {
              type: Type.OBJECT,
              properties: {
                title: { type: Type.STRING },
                description: { type: Type.STRING },
                evidence: { type: Type.STRING }
              },
              required: ["title", "description", "evidence"]
            }
          },
          demographic_insight: { type: Type.STRING },
          most_helpful: {
            type: Type.OBJECT,
            properties: {
              summary: { type: Type.STRING },
              themes: {
                type: Type.ARRAY,
                items: {
                  type: Type.OBJECT,
                  properties: {
                    theme: { type: Type.STRING },
                    mentions: { type: Type.STRING },
                    example: { type: Type.STRING }
                  },
                  required: ["theme", "mentions", "example"]
                }
              }
            },
            required: ["summary", "themes"]
          },
          improvement: {
            type: Type.OBJECT,
            properties: {
              summary: { type: Type.STRING },
              top_need: { type: Type.STRING },
              ranked_items: {
                type: Type.ARRAY,
                items: {
                  type: Type.OBJECT,
                  properties: {
                    item: { type: Type.STRING },
                    count: { type: Type.STRING },
                    share: { type: Type.STRING }
                  },
                  required: ["item", "count", "share"]
                }
              }
            },
            required: ["summary", "top_need", "ranked_items"]
          },
          freetext_analysis: {
            type: Type.OBJECT,
            properties: {
              summary: { type: Type.STRING },
              themes: {
                type: Type.ARRAY,
                items: {
                  type: Type.OBJECT,
                  properties: {
                    theme: { type: Type.STRING },
                    sentiment: { type: Type.STRING },
                    quote: { type: Type.STRING }
                  },
                  required: ["theme", "sentiment", "quote"]
                }
              }
            },
            required: ["summary", "themes"]
          },
          recommendations: {
            type: Type.ARRAY,
            items: {
              type: Type.OBJECT,
              properties: {
                course_name: { type: Type.STRING },
                priority: { type: Type.INTEGER },
                linked_weakness: { type: Type.STRING },
                linked_evidence: { type: Type.STRING },
                rationale: { type: Type.STRING },
                expected_effect: { type: Type.STRING },
                target: { type: Type.STRING }
              },
              required: ["course_name", "priority", "linked_weakness", "linked_evidence", "rationale", "expected_effect", "target"]
            }
          },
          limitations: { type: Type.STRING },
          closing_remarks: { type: Type.STRING }
        },
        required: [
          "methodology_note",
          "executive_summary",
          "overall_grade",
          "grade_rationale",
          "strengths",
          "weaknesses",
          "demographic_insight",
          "most_helpful",
          "improvement",
          "freetext_analysis",
          "recommendations",
          "limitations",
          "closing_remarks"
        ]
      };

      reloadEnv();
      const provider = (process.env.LLM_PROVIDER || "gpt").toLowerCase();
      let parsedJson: any = {};

      if (provider === "gpt") {
        const openai = getOpenAiClient();
        const model = process.env.OPENAI_MODEL || "gpt-4o-mini";
        
        const chatCompletion = await openai.chat.completions.create({
          model: model,
          messages: [
            {
              role: "system",
              content: systemInstruction,
            },
            {
              role: "user",
              content: userPrompt,
            },
          ],
          response_format: { type: "json_object" },
          temperature: 0.1,
        });

        const replyContent = chatCompletion.choices[0]?.message?.content || "{}";
        parsedJson = JSON.parse(replyContent);
      } else {
        const ai = getAiClient();
        const response = await ai.models.generateContent({
          model: "gemini-3.5-flash",
          contents: userPrompt,
          config: {
            systemInstruction,
            responseMimeType: "application/json",
            responseSchema,
            temperature: 0.1, // low temp for deterministic compliance
          },
        });
        parsedJson = JSON.parse(response.text || "{}");
      }

      res.json(parsedJson);

    } catch (error: any) {
      console.error("Analysis Error:", error);
      res.status(500).json({ 
        error: error.message || "리포트 생성 도중 오류가 발생했습니다.",
        details: error.stack
      });
    }
  });

  // Vite middleware dynamic integration for development, standard statics for production
  if (process.env.NODE_ENV !== "production") {
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: "spa",
    });
    app.use(vite.middlewares);
  } else {
    const distPath = path.join(process.cwd(), "dist");
    app.use(express.static(distPath));
    app.get("*", (req, res) => {
      res.sendFile(path.join(distPath, "index.html"));
    });
  }

  // Start full-stack server
  app.listen(PORT, "0.0.0.0", () => {
    console.log(`Server running on http://0.0.0.0:${PORT}`);
  });
}

startServer();
