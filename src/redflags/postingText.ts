/**
 * Two generic checks on a posting's own text (v0.9.6 addendum): wording that limits AI use in the application, and lines
 * that say what the CV must contain. Pure; works sentence by sentence so a long pasted paragraph still splits.
 */
export interface PostingScan {
  /** Sentences that limit AI use in the application. */
  aiPolicy: string[];
  /** Sentences that require specific CV content. */
  requiredCv: string[];
}

export const AI_POLICY_NOTE =
  "This employer limits AI use in applications: draft only, rewrite in your own words, and read their policy before submitting.";

const sentences = (text: string) =>
  text
    .split(/\n+|(?<=[.!?])\s+/)
    .map((s) => s.replace(/\s+/g, " ").trim())
    .filter(Boolean);

const AI = /\b(generative AI|gen ?AI|AI|artificial intelligence|ChatGPT|chatbots?|large language models?|LLMs?)\b/i;
/** The sentence is about the candidate's application, not the job. */
const APPLYING = /\b(your application|applications? (form|process)|applying|when you apply|submission|cover letter|CV|resume|candidates?|applicants?|your (answers|responses))\b/i;
const LIMITING = /\b(guidelines?|guidance|polic(y|ies)|avoid|prohibit\w*|restrict\w*|permitted|allowed|own words|own work)\b/i;

function limitsAi(s: string): boolean {
  if (/\bin (your|their) own words\b/i.test(s)) return true;
  if (/\bAI[- ]use (guidelines?|guidance|polic(y|ies))\b/i.test(s)) return true;
  if (/\b(do not|don't|must not|should not|please avoid|avoid|not (be )?(permitted|allowed) to) us(e|ing) (of )?(generative AI|AI|artificial intelligence|ChatGPT|chatbots?)\b/i.test(s)) return true;
  if (/\bown work\b/i.test(s) && APPLYING.test(s)) return true;
  return AI.test(s) && APPLYING.test(s) && LIMITING.test(s);
}

const CV = String.raw`(CVs?|resumes?|résumés?|applications?)`;
const REQUIRED_CV = [
  new RegExp(String.raw`\b${CV}\b.{0,40}\b(must|should|needs? to|is to) (include|contain|show|list|state|detail)\b`, "i"),
  new RegExp(String.raw`\bensure (that )?your ${CV}\b.{0,30}\b(includes?|contains?|shows?|lists?|states?|details?)\b`, "i"),
  /\b(please )?include (your |all )?(grades|predicted grades|A[- ]?levels?|UCAS|GCSEs?|modules|degree classification|expected (grade|classification))\b/i,
];

export function scanPosting(text: string): PostingScan {
  const all = sentences(text);
  return {
    aiPolicy: all.filter(limitsAi),
    requiredCv: all.filter((s) => REQUIRED_CV.some((re) => re.test(s))),
  };
}
