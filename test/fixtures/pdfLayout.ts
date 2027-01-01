import type { ResolvedLetter } from "../../src/cv/letter.ts";
import type { ResolvedCv } from "../../src/cv/resolve.ts";

/** Long, varied lines that wrap, over two pages, to compare where lines break between renderer versions. */
const long = (n: number) =>
  `Cleaned ${n * 1500} records with Python and pandas, checked totals against the source system, wrote a short note for each fix, ` +
  `and handed a reproducible notebook to the team (about ${n + 3} hours a week, in term time only).`;

export const LAYOUT_CV: ResolvedCv = {
  name: "Sam Example",
  title: "Data / AI Placement Student | BSc Computer Science, Example University",
  contact: "sam@example.com | 01632 960123 | Anytown, UK | github.com/sam-example",
  availability: "Availability: up to 20 hours a week in term time, weekends and evenings",
  headline:
    "Second-year Computer Science student who builds small, tested data tools: cleaning, validating and reporting on real datasets in Python, SQL and Power BI, with clear notes for non-technical readers.",
  sections: [
    { heading: "Skills", items: [], lines: ["Languages: Python, TypeScript, SQL, R (basic)", "Tools: Git, Power BI, Google Sheets, Excel (pivot tables, XLOOKUP), Jupyter"] },
    {
      heading: "Experience",
      items: Array.from({ length: 6 }, (_, i) => ({
        title: `Data Analyst (freelance) ${i + 1}`,
        details: "Example Analytics | Remote | Jun 2026 - Present",
        bullets: [long(i + 1), "Built weekly dashboards in Power BI for non-technical stakeholders; cut the Monday report from 2 hours to 20 minutes.", long(i + 7)],
      })),
      lines: [],
    },
    { heading: "Education and certifications", items: [{ title: "BSc Computer Science", details: "Example University | 2026 - 2030", bullets: ["Modules include data structures, databases and web application development."] }], lines: [] },
  ],
};

export const LAYOUT_LETTER: ResolvedLetter = {
  name: "Sam Example",
  contact: "sam@example.com | 01632 960123 | Anytown, UK",
  greeting: "Dear Hiring Manager,",
  paragraphs: [
    "I am applying for the Data Analysis Placement at Example Cafe Group, starting in July 2027. I am a second-year Computer Science student at Example University, and the placement's focus on cleaning sales data and reporting it clearly is the work I have enjoyed most so far.",
    "Since June 2026 I have worked as a freelance data analyst for Example Analytics. I clean and validate client datasets with Python and pandas, check totals against the source system, and build weekly Power BI dashboards for people who do not read code. One client's Monday report went from two hours to twenty minutes.",
    "I also built a small MCP server in TypeScript that reads and updates a Google Sheet, with unit tests for the parser and every tool. It taught me to write checks before trusting a result, and to explain a change in a short note that someone else can follow without me.",
    "Before that I worked as a shop assistant at Example Store, serving customers and handling cash at the till. It taught me to stay accurate and polite when a queue is long, which I expect matters just as much when a report is due at nine o'clock.",
    "I would welcome the chance to bring this care for accurate data to your team. I am available for an interview at any time, and I can start on the date the posting gives.",
  ],
  signOff: "Kind regards,",
};
