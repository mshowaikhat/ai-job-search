// The made-up job search behind the README pictures and the walkthrough (scripts/showcase.ts): a fictional junior
// software and AI engineer in Riyadh, three weeks into looking. Everything here is invented: the companies, the postings
// and the person. Unlike the test scenarios in scenarios.ts, which are built to put the screens in every state, this one
// is built to read like a believable search: a spread of scores with reasons, a few jobs saved and a few applied to, six
// followed companies with one that needs attention, and a couple of rules.
import type { Method } from "../server/discover/ats.ts";
import type { FixtureApplication,FixtureJob, FixtureOptions, FixtureRule, FixtureScore, FixtureSkip, FixtureSuggestion, Said } from "./fixture_workspace.ts";
import type { Source } from "../server/refresh.ts";
import { sampleCv, sampleJob, TAILORED } from "../server/cv/sample.ts";
import type { Lang } from "../server/scoring/score.ts";

const said = (en: string, ar: string): Said => ({ en, ar });
const fit = (score: number, summary: Said, reasons: Said[], gaps: Said[] = []): FixtureScore => ({ score, reasons, gaps, summary });
const grouped = (n: number) => String(n).replace(/\B(?=(\d{3})+(?!\d))/g, ",");
const sar = (min: number, max?: number) => ({
  text: max ? `SAR ${grouped(min)} to ${grouped(max)} a month` : `SAR ${grouped(min)} a month`,
  min, max, currency: "SAR", period: "month" as const,
});

type Parts = { about: string; doing: string[]; want: string[]; nice?: string[]; offer?: string[] };
const block = (heading: string, lines: string[]) => ["", heading, ...lines.map((l) => `- ${l}`)];
// A posting as a careers page writes it, in English.
const english = ({ about, doing, want, nice, offer }: Parts) =>
  ["About the role", about, ...block("What you will do", doing), ...block("What we look for", want), ...(nice ? block("Nice to have", nice) : []), ...(offer ? block("What we offer", offer) : [])].join("\n");
// The same, in Arabic.
const arabic = ({ about, doing, want, nice, offer }: Parts) =>
  ["عن الدور", about, ...block("ما ستقوم به", doing), ...block("ما نبحث عنه", want), ...(nice ? block("ميزات إضافية", nice) : []), ...(offer ? block("ما نقدمه", offer) : [])].join("\n");

// ---------------------------------------------------------------- companies

const company = (name: string, host: string) => ({ name, careers_url: `https://${host}/careers` });
const QIMMA = "Qimma Labs";
const MIZAN = "Mizan Pay";
const MADAR = "مدار للحلول الرقمية";
const TILAL = "Tilal Health";
const JADWAL = "Jadwal Logistics";
const BARQ = "Barq Mobility";

// Six followed companies: four read through an applicant tracking system or a list of jobs, one whose careers page
// lists no jobs the app can read (its jobs still arrive through LinkedIn), and one read two days ago.
const FOLLOWED = [
  company(QIMMA, "careers.qimma-labs.example"),
  company(MIZAN, "jobs.mizanpay.example"),
  company(MADAR, "careers.madar-digital.example"),
  company(TILAL, "careers.tilalhealth.example"),
  company(JADWAL, "jobs.jadwal-logistics.example"),
  company(BARQ, "careers.barqmobility.example"),
];
const FOUND: Record<string, Method> = {
  [QIMMA]: { kind: "reader", vendor: "greenhouse", board: "qimma-labs", url: "https://job-boards.greenhouse.io/qimma-labs" },
  [MIZAN]: { kind: "reader", vendor: "workable", board: "mizan-pay", url: "https://apply.workable.com/mizan-pay" },
  [MADAR]: { kind: "list", url: "https://careers.madar-digital.example/careers", vendor: null },
  [TILAL]: { kind: "list", url: "https://careers.tilalhealth.example/careers", vendor: null },
  [JADWAL]: { kind: "list", url: "https://jobs.jadwal-logistics.example/careers", vendor: null },
  [BARQ]: { kind: "none" },
};
const HISTORY = { [QIMMA]: [4, 6], [MIZAN]: [5, 5], [MADAR]: [7, 8], [TILAL]: [3, 4], [JADWAL]: [6, 6], [BARQ]: [0, 0] } as Record<string, number[]>;

// Four companies hiring for the person's roles that they do not follow yet.
const SUGGESTIONS: FixtureSuggestion[] = [
  { name: "Sidra Cloud", careersUrl: "https://careers.sidracloud.example", open: 9, matches: 4, sector: "software", city: "riyadh" },
  { name: "الأفق للتحليلات", careersUrl: "https://jobs.alufuq-analytics.example", open: 6, matches: 3, sector: "ai", city: "riyadh" },
  { name: "Zaytoun Commerce", careersUrl: "https://careers.zaytoun-commerce.example", open: 14, matches: 3, sector: "ecommerce", city: "jeddah" },
  { name: "Safar Auto", careersUrl: "https://jobs.safarauto.example", open: 3, matches: 1, sector: "automotive", city: "riyadh" },
];

// ---------------------------------------------------------------- jobs in the Inbox

const AI_ENGINEER = "AI Engineer, Applied LLMs";
const AI_ENGINEER_FIT = fit(91, said("An applied AI role that matches the stack you build in and the stage you are at.", "دور في الذكاء الاصطناعي التطبيقي يطابق الأدوات التي تبني بها ومرحلتك المهنية."), [
  said("Python, FastAPI and retrieval work are the stack you build in", "Python وFastAPI والاسترجاع المعرفي هي الأدوات التي تبني بها"),
  said("Hybrid in Riyadh, three days in the office", "هجين في الرياض بثلاثة أيام في المكتب"),
  said("Asks for one to three years, and you have two", "يطلب من سنة إلى ثلاث سنوات ولديك سنتان"),
], [said("Prefers vector database experience beyond pgvector", "يفضّل خبرة في قواعد البيانات المتجهية تتجاوز pgvector")]);
const AI_ENGINEER_POSTING = english({
  about: "Qimma Labs builds Arabic-first AI assistants for banks and government services. We are hiring an AI engineer for our applied team in Riyadh, to take retrieval and evaluation work from a prototype to a service people rely on.",
  doing: [
    "Build retrieval-augmented generation pipelines in Python for Arabic and English documents.",
    "Write evaluation sets and track answer quality, latency and cost across releases.",
    "Turn prototypes into FastAPI services with tests and monitoring.",
    "Work with product managers and customer engineers to scope each use case.",
  ],
  want: [
    "A degree in computer science, engineering or a related field.",
    "One to three years of building software in Python.",
    "Hands-on work with an LLM API and a vector store.",
    "Comfortable reading and writing both Arabic and English.",
  ],
  nice: ["PostgreSQL and Docker in daily use.", "A public project, thesis or paper in natural language processing."],
  offer: ["Hybrid work: three days a week in our Riyadh office.", "Medical insurance and an annual learning budget.", "A small team where you will ship in your first month."],
});

const JUNIOR_BACKEND = "Junior Backend Engineer";
const JUNIOR_BACKEND_FIT = fit(84, said("An entry-level backend role in the languages and database you already use.", "دور مبتدئ في الخلفية بلغات وقاعدة بيانات تستخدمها فعلًا."), [
  said("Python and PostgreSQL, both in your recent work", "Python وPostgreSQL، وكلاهما في عملك الأخير"),
  said("Entry level, which is the stage you are looking for", "مستوى مبتدئ وهو المرحلة التي تبحث عنها"),
  said("Pay is above the minimum you set", "الراتب أعلى من الحد الأدنى الذي حددته"),
], [said("Payments experience is a plus, and you have none", "خبرة المدفوعات ميزة إضافية وليست لديك")]);
const JUNIOR_BACKEND_POSTING = english({
  about: "Mizan Pay moves money for small businesses across the Kingdom. Our payments team in Riyadh is looking for a junior backend engineer to build and maintain the services behind settlement and reporting.",
  doing: ["Build and test Python services that process and reconcile payments.", "Write SQL and migrations for PostgreSQL.", "Review code with senior engineers and fix what production tells us."],
  want: ["A degree in computer science or a related field, or equivalent project work.", "Up to two years of experience in Python or a similar language.", "Solid SQL and a habit of writing tests."],
  nice: ["Interest in payments or financial systems."],
  offer: ["On site in Riyadh, with Thursday afternoons for learning.", "Mentoring from a senior engineer."],
});

const SOFTWARE_AR = "مهندس برمجيات";
const SOFTWARE_AR_FIT = fit(79, said("A software role in Riyadh that uses the languages you know.", "دور برمجي في الرياض يستخدم اللغات التي تعرفها."), [
  said("Uses Python and TypeScript, both on your list", "يستخدم Python وTypeScript وكلاهما في قائمتك"),
  said("Based in Riyadh, on site", "مقر العمل في الرياض بالحضور المباشر"),
], [said("Asks for experience with Kubernetes", "يطلب خبرة في Kubernetes")]);
const SOFTWARE_AR_POSTING = arabic({
  about: "تبني مدار للحلول الرقمية منصات للجهات الحكومية والخاصة في المملكة. نبحث عن مهندس برمجيات ينضم إلى فريق المنتجات في الرياض ويشارك في بناء الخدمات وتطويرها.",
  doing: ["تطوير خدمات خلفية بلغة Python وواجهات بلغة TypeScript.", "كتابة اختبارات آلية ومراجعة الشيفرة مع الفريق.", "المشاركة في تصميم الحلول مع مديري المنتجات وتحسينها بعد الإطلاق."],
  want: ["شهادة جامعية في علوم الحاسب أو الهندسة.", "خبرة من سنة إلى ثلاث سنوات في تطوير البرمجيات.", "معرفة بقواعد البيانات العلائقية وأدوات Git.", "إجادة العربية والإنجليزية."],
  nice: ["خبرة في Docker وخدمات الحوسبة السحابية."],
  offer: ["دوام كامل من الأحد إلى الخميس.", "تأمين طبي وتدريب سنوي."],
});

const ML_ENGINEER = "Machine Learning Engineer";
const ML_ENGINEER_FIT = fit(68, said("A machine learning role close to your thesis, with some production work to learn.", "دور في تعلم الآلة قريب من مشروع تخرجك مع جانب إنتاجي تتعلمه."), [
  said("PyTorch, which you used in your graduation project", "PyTorch الذي استخدمته في مشروع تخرجك"),
  said("In Riyadh, inside your places", "في الرياض ضمن الأماكن التي اخترتها"),
], [said("Wants models deployed to production, which is new to you", "يريد نماذج منشورة في الإنتاج وهذا جديد عليك"), said("Healthcare data rules are new to you", "قواعد البيانات الصحية جديدة عليك")]);
const ML_ENGINEER_POSTING = english({
  about: "Tilal Health connects clinics to patients through a booking and records platform used across Riyadh. Our data team is hiring a machine learning engineer to improve appointment prediction and document classification.",
  doing: ["Train and evaluate models for no-show prediction and for sorting scanned documents.", "Package models as services and watch them in production.", "Work with clinicians to check that results make sense."],
  want: ["A degree in computer science, statistics or a related field.", "Two years of experience with PyTorch or scikit-learn.", "Strong Python and comfort with SQL."],
  offer: ["Hybrid work from our Riyadh office.", "Health insurance for you and your family."],
});

// A frontend role the walkthrough's person removes (never part of the pictures' Inbox): the third removal of its kind.
const FRONTEND = "Frontend Developer";
const FRONTEND_FIT = fit(62, said("A frontend role where React is the main tool, the lighter side of what you do.", "دور في الواجهات الأمامية تُعد React فيه الأداة الرئيسية وهو الجانب الأخف مما تعمله."), [
  said("TypeScript and Node, which you use", "TypeScript وNode اللذان تستخدمهما"),
  said("A growing team, so you would own real features", "فريق ينمو، لذلك ستملك ميزات حقيقية"),
], [said("React is the main tool, and you have used it on one project", "React هو الأداة الرئيسية وقد استخدمته في مشروع واحد"), said("Mostly screens, with little backend work", "معظمه شاشات مع قليل من العمل الخلفي")]);
const FRONTEND_POSTING = english({
  about: "Barq Mobility runs a ride and delivery app for cities across the Kingdom. We need a frontend developer to build the screens drivers and customers use every day.",
  doing: ["Build screens and flows in React and TypeScript.", "Work with designers on a shared component library.", "Fix bugs reported by drivers and support, with tests."],
  want: ["Two or more years of experience with React and TypeScript.", "An eye for details on small screens.", "Good judgment about what to build first."],
});

const FULL_STACK = "Full Stack Developer";
const FULL_STACK_FIT = fit(66, said("A full stack role where the frontend side is the lighter match.", "دور شامل للواجهتين والجانب الأمامي فيه هو الأخف تطابقًا."), [
  said("TypeScript and Node, which you use", "TypeScript وNode اللذان تستخدمهما"),
  said("A growing team, so you would own real features", "فريق ينمو، لذلك ستملك ميزات حقيقية"),
], [said("React is the main tool, and you have used it on one project", "React هو الأداة الرئيسية وقد استخدمته في مشروع واحد")]);
const FULL_STACK_POSTING = english({
  about: "Barq Mobility runs a ride and delivery app for cities across the Kingdom. We need a full stack developer to build features for drivers and customers.",
  doing: ["Build features in React and Node.js, from the screen to the database.", "Fix bugs reported by drivers and support, with tests.", "Ship small changes often."],
  want: ["Two or more years of experience with JavaScript or TypeScript.", "Experience with React and a SQL database.", "Good judgment about what to build first."],
});

const PLATFORM = "Software Engineer, Platform";
const PLATFORM_FIT = fit(72, said("A platform role with the internal tools and services you have built.", "دور في المنصات بأدوات وخدمات داخلية سبق أن بنيت مثلها."), [
  said("Internal tools and APIs, like the ones you build now", "أدوات داخلية وواجهات برمجية مثل التي تبنيها الآن"),
  said("Based in Riyadh, near you", "مقر العمل في الرياض قريبًا منك"),
], [said("Asks for Go, which you have not used", "يطلب Go الذي لم تستخدمه")]);

const DATA_ENGINEER = "Data Engineer";
const DATA_ENGINEER_FIT = fit(58, said("Data pipelines work that overlaps with some of yours.", "عمل على خطوط البيانات يتقاطع مع بعض عملك."), [
  said("Python and SQL, as you use daily", "Python وSQL كما تستخدمهما يوميًا"),
], [said("Spark is required and is new to you", "يشترط Spark وهو جديد عليك"), said("Asks for three years in data engineering", "يطلب ثلاث سنوات في هندسة البيانات")]);

const ML_AR = "مهندس تعلم آلي";
const ML_AR_FIT = fit(71, said("A machine learning role in Riyadh that fits your thesis work.", "دور في تعلم الآلة بالرياض يناسب عملك في مشروع التخرج."), [
  said("Models for Arabic text, which you worked on", "نماذج للنصوص العربية وقد عملت عليها"),
  said("Python and PyTorch, both on your list", "Python وPyTorch وكلاهما في قائمتك"),
], [said("Wants a master's degree for the senior track", "يفضّل درجة الماجستير للمسار المتقدم")]);
const ML_AR_POSTING = arabic({
  about: "تعمل الأفق للتحليلات مع شركات التجزئة والاتصالات على نماذج لفهم النصوص العربية وتحليل آراء العملاء. نبحث عن مهندس تعلم آلي في الرياض.",
  doing: ["تدريب نماذج لتصنيف النصوص العربية وتقييمها.", "تجهيز البيانات وتنظيفها وبناء خطوط معالجة قابلة للتكرار.", "عرض النتائج على العملاء بلغة واضحة."],
  want: ["شهادة جامعية في علوم الحاسب أو الإحصاء.", "خبرة سنتين في Python وPyTorch أو ما يماثلهما.", "فهم جيد لمعالجة اللغة الطبيعية."],
  offer: ["دوام هجين من مكتبنا في الرياض.", "تأمين طبي وميزانية للتعلم."],
});

const FLUTTER = "Mobile Developer (Flutter)";
const FLUTTER_FIT = fit(52, said("A mobile role that uses a tool you have only tried once.", "دور في تطبيقات الجوال بأداة جربتها مرة واحدة فقط."), [
  said("Flutter, which you used for one app", "Flutter الذي استخدمته في تطبيق واحد"),
], [said("Asks for two years of mobile work", "يطلب سنتين من العمل على تطبيقات الجوال"), said("Mostly screens, little backend", "معظمه شاشات وقليل من الخلفية")]);

const JAVA = "Backend Engineer (Java)";
const JAVA_FIT = fit(55, said("A backend role in a language that is not yet on your list.", "دور في الخلفية بلغة ليست بعد في قائمتك."), [
  said("Backend services and PostgreSQL, as you work now", "خدمات خلفية وPostgreSQL كما تعمل الآن"),
], [said("Java and Spring are required", "يشترط Java وSpring"), said("Asks for three years", "يطلب ثلاث سنوات")]);

const QA = "QA Automation Engineer";
const QA_FIT = fit(41, said("A testing role, which is a step sideways from engineering.", "دور في الاختبار وهو خطوة جانبية عن الهندسة."), [
  said("Python test scripts, which you write", "سكربتات اختبار بلغة Python وأنت تكتبها"),
], [said("Mostly manual testing", "معظمه اختبار يدوي"), said("Not the engineering role you want", "ليس دور الهندسة الذي تريده")]);

const DEVOPS = "DevOps Engineer";
const DEVOPS_FIT = fit(38, said("An infrastructure role with little software to write.", "دور في البنية التحتية وفيه قليل من البرمجة."), [
  said("Docker, which you use", "Docker الذي تستخدمه"),
], [said("Mostly Kubernetes and Terraform, both new to you", "معظمه Kubernetes وTerraform وكلاهما جديد عليك"), said("On call every other week", "مناوبة كل أسبوعين")]);

const SUPPORT = "Technical Support Engineer";
const SUPPORT_FIT = fit(33, said("A support role with a little scripting.", "دور في الدعم الفني مع قليل من البرمجة."), [
  said("Some Python scripting", "بعض السكربتات بلغة Python"),
], [said("Mostly answering tickets, not building", "معظمه الرد على التذاكر لا البناء"), said("Below the engineering work you are looking for", "أقل من عمل الهندسة الذي تبحث عنه")]);

const IT_SUPPORT = "IT Support Specialist";
const IT_SUPPORT_FIT = fit(21, said("An office IT role, far from software engineering.", "دور في تقنية المعلومات المكتبية بعيد عن هندسة البرمجيات."), [
  said("Based in Riyadh", "مقر العمل في الرياض"),
], [said("Helpdesk and hardware, no coding", "دعم مكتبي وأجهزة دون برمجة"), said("Well below your experience", "أقل بكثير من خبرتك")]);

const postedAgo = (days: number) => ({ postedDaysAgo: days });
// A day this many days ahead, as a posting writes it ("8 December 2026"), so the closing day on a row stays near whenever the picture is taken.
const inDays = (days: number) => new Date(Date.now() + days * 86_400_000).toLocaleDateString("en-GB", { day: "numeric", month: "long", year: "numeric" });
// The latest check found five of these; the rest were found earlier. The last three are set aside before any AI reads
// them (a senior title, a word the person leaves out, a city they did not choose); the Cloud Engineer waits for its text.
const INBOX: FixtureJob[] = [
  { title: AI_ENGINEER, company: QIMMA, location: "Riyadh", salary: sar(14_000, 18_000), employmentType: "full_time", ...postedAgo(0), foundDaysAgo: 0, score: AI_ENGINEER_FIT, description: AI_ENGINEER_POSTING },
  { title: JUNIOR_BACKEND, company: MIZAN, location: "Riyadh", salary: sar(11_000, 14_000), employmentType: "full_time", ...postedAgo(1), foundDaysAgo: 0, score: JUNIOR_BACKEND_FIT, description: JUNIOR_BACKEND_POSTING },
  { title: SOFTWARE_AR, company: MADAR, location: "الرياض", salary: sar(12_000, 15_000), employmentType: "full_time", ...postedAgo(1), foundDaysAgo: 0, score: SOFTWARE_AR_FIT, description: SOFTWARE_AR_POSTING },
  { title: ML_ENGINEER, company: TILAL, location: "Riyadh", salary: sar(15_000, 19_000), employmentType: "full_time", ...postedAgo(2), foundDaysAgo: 0, score: ML_ENGINEER_FIT, description: ML_ENGINEER_POSTING },
  { title: FULL_STACK, company: BARQ, location: "Riyadh", linkedin: true, employmentType: "full_time", ...postedAgo(1), foundDaysAgo: 0, score: FULL_STACK_FIT, description: FULL_STACK_POSTING },
  { title: PLATFORM, company: JADWAL, location: "Riyadh", salary: sar(13_000, 17_000), employmentType: "full_time", ...postedAgo(4), foundDaysAgo: 3, seen: true, score: PLATFORM_FIT,
    description: english({
      about: "Jadwal Logistics plans routes and warehouse work for retailers across the Kingdom. The platform team builds the internal tools and services the planners use every day.",
      doing: ["Build and run internal APIs and the jobs behind route planning.", "Improve the speed and reliability of our scheduling service.", "Help planners with the tools they need, and ship them."],
      want: ["Two to four years of software engineering experience.", "Experience with Python or Go, and with a SQL database.", "Care for tests and clear code."],
      offer: ["Hybrid work from Riyadh.", "A team of eight engineers."],
    }) },
  { title: DATA_ENGINEER, company: QIMMA, location: "Riyadh", salary: sar(15_000, 20_000), employmentType: "full_time", ...postedAgo(5), foundDaysAgo: 4, seen: true, score: DATA_ENGINEER_FIT,
    description: english({
      about: "Qimma Labs is hiring a data engineer to build the pipelines that feed our assistants with documents from banks and agencies.",
      doing: ["Build batch pipelines with Python and Spark.", "Keep the document store clean, searchable and on schedule.", "Add checks that catch bad data before our models see it."],
      want: ["Three years of experience in data engineering.", "Spark and SQL.", "Comfort with cloud storage and orchestration tools."],
    }) },
  { title: ML_AR, company: "الأفق للتحليلات", location: "الرياض", linkedin: true, employmentType: "full_time", ...postedAgo(3), foundDaysAgo: 3, seen: true, score: ML_AR_FIT, description: ML_AR_POSTING },
  { title: FLUTTER, company: MIZAN, location: "Riyadh", salary: sar(12_000, 15_000), employmentType: "full_time", ...postedAgo(7), foundDaysAgo: 6, seen: true, score: FLUTTER_FIT,
    description: english({
      about: "Mizan Pay's merchant app is used by thousands of shops. We are looking for a mobile developer to build and polish its screens.",
      doing: ["Build screens and flows in Flutter.", "Work with designers on small improvements every week.", "Fix crashes reported by merchants."],
      want: ["Two years of mobile development.", "Flutter or React Native in a shipped app.", "Attention to how an app feels."],
    }) },
  { title: JAVA, company: BARQ, location: "Riyadh", linkedin: true, employmentType: "full_time", ...postedAgo(8), foundDaysAgo: 7, seen: true, score: JAVA_FIT,
    description: english({
      about: "Barq Mobility is growing its backend team to keep up with new cities and new services.",
      doing: ["Build and maintain Java services on Spring Boot.", "Design APIs used by the driver and customer apps.", "Be part of the on-call rota."],
      want: ["Three years of Java.", "Experience with PostgreSQL and message queues.", "A clear way of writing about technical decisions."],
    }) },
  { title: QA, company: JADWAL, location: "Riyadh", employmentType: "full_time", ...postedAgo(9), foundDaysAgo: 8, seen: true, score: QA_FIT,
    description: english({
      about: "Jadwal's planning tools need more testing. We are hiring a QA automation engineer to grow our test suites.",
      doing: ["Write and maintain automated tests for web and API.", "Run manual checks before each release.", "Report bugs with clear steps."],
      want: ["Two years in QA or testing.", "Selenium or Playwright.", "Careful, patient work."],
    }) },
  { title: DEVOPS, company: BARQ, location: "Riyadh", linkedin: true, employmentType: "full_time", ...postedAgo(10), foundDaysAgo: 9, seen: true, score: DEVOPS_FIT,
    description: english({
      about: "Barq Mobility is hiring a DevOps engineer to run its cloud infrastructure.",
      doing: ["Manage Kubernetes clusters and Terraform modules.", "Improve deployment pipelines.", "Join the on-call rota every other week."],
      want: ["Four years of DevOps or SRE work.", "Kubernetes and Terraform in production.", "Monitoring and incident response."],
    }) },
  { title: SUPPORT, company: TILAL, location: "Riyadh", employmentType: "full_time", ...postedAgo(11), foundDaysAgo: 9, seen: true, score: SUPPORT_FIT,
    description: english({
      about: "Tilal Health's support team helps clinics use the booking platform. We need a technical support engineer.",
      doing: ["Answer clinic tickets and calls in Arabic and English.", "Write small scripts to fix data problems.", "Pass bugs to engineering with clear notes."],
      want: ["One year in technical support.", "Basic SQL and scripting.", "Patience and clear writing."],
    }) },
  { title: IT_SUPPORT, company: JADWAL, location: "Riyadh", employmentType: "full_time", ...postedAgo(12), foundDaysAgo: 10, seen: true, score: IT_SUPPORT_FIT,
    description: english({
      about: "Jadwal Logistics is looking for an IT support specialist for its head office.",
      doing: ["Set up laptops and accounts for new staff.", "Fix printer, network and email problems.", "Keep the equipment list up to date."],
      want: ["A diploma in IT.", "Two years of helpdesk work.", "Good manners with colleagues."],
    }) },
  { title: "Graduate Program", company: MADAR, location: "Riyadh", employmentType: "full_time", ...postedAgo(6), foundDaysAgo: 2, seen: true,
    score: fit(74, said("A two-year graduate program that rotates through teams, for people early in their careers.", "برنامج للخريجين مدته سنتان يتنقل بين الفرق لمن هم في بداية مسيرتهم."), [
      said("Open to graduates with up to one year of experience, which is your stage", "مفتوح للخريجين بخبرة تصل إلى سنة وهذه مرحلتك"),
      said("Rotations include software engineering, in Riyadh", "تشمل التنقلات هندسة البرمجيات في الرياض"),
    ], [said("The track is chosen after the first rotation, so the work may not be software", "يُحدد المسار بعد التنقل الأول وقد لا يكون العمل برمجيًا")]),
    description: english({
      about: `Madar Digital Solutions runs a two-year graduate development program for new engineers. You rotate through three product teams and choose where to stay. Apply by ${inDays(6)}.`,
      doing: ["Spend eight months in each of three product teams.", "Ship real changes with a mentor from your first week.", "Present what you learned at the end of each rotation."],
      want: ["A degree in computer science, engineering or a related field, finished in the last two years.", "Up to one year of work experience.", "Good Arabic and English."],
      offer: ["A salary from the first day.", "Medical insurance and a learning budget."],
    }) },
  { title: "Tamheer Software Trainee", company: TILAL, location: "Riyadh", employmentType: "full_time", ...postedAgo(5), foundDaysAgo: 2, seen: true,
    score: fit(63, said("A paid training placement in software, which is not a job but builds the experience you need.", "تدريب مدفوع في البرمجة وهو ليس وظيفة لكنه يبني الخبرة التي تحتاجها."), [
      said("Software engineering with Python, which you use", "هندسة البرمجيات بلغة Python التي تستخدمها"),
      said("In Riyadh, with a monthly stipend", "في الرياض مع مكافأة شهرية"),
    ], [said("Six months only, and it does not lead to a job by itself", "ستة أشهر فقط ولا يؤدي إلى وظيفة بحد ذاته")]),
    description: english({
      about: `Tilal Health takes Tamheer trainees through the HRDF program for six months, with a monthly stipend. This placement is in our platform team. Applications close on ${inDays(11)}.`,
      doing: ["Work on the booking platform with an engineer beside you.", "Fix small bugs and write tests.", "Present one small feature at the end."],
      want: ["A recent graduate in computer science or a related field.", "Python or JavaScript from your studies.", "Registered with Tamheer."],
    }) },
  { title: "Cloud Engineer", company: MIZAN, location: "Riyadh", salary: sar(13_000, 17_000), employmentType: "full_time", ...postedAgo(0), foundDaysAgo: 0,
    score: fit(57, said("A cloud role that leans on tools you have only touched.", "دور في الحوسبة السحابية يعتمد على أدوات لمستها فقط."), [
      said("Docker and basic AWS from your projects", "Docker وأساسيات AWS من مشاريعك"),
    ], [said("Terraform is required and is new to you", "يشترط Terraform وهو جديد عليك"), said("Asks for two years of cloud work", "يطلب سنتين من العمل على السحابة")]),
    description: english({
      about: "Mizan Pay is moving more of its payment services to the cloud and needs an engineer to help run them there.",
      doing: ["Deploy and monitor services on AWS.", "Write Terraform for new environments.", "Help developers ship safely."],
      want: ["Two years of cloud or infrastructure work.", "AWS and Docker.", "Terraform or a similar tool."],
    }) },
  { title: "Senior Software Engineer", company: QIMMA, location: "Riyadh", salary: sar(24_000, 30_000), employmentType: "full_time", ...postedAgo(6), foundDaysAgo: 5, seen: true,
    description: english({
      about: "Qimma Labs is looking for a senior software engineer to lead the design of the platform behind its assistants.",
      doing: ["Lead the architecture of our services.", "Mentor engineers on the team.", "Own reliability for the platform."],
      want: ["Eight or more years of software engineering.", "Experience leading a team.", "Deep knowledge of distributed systems."],
    }) },
  { title: "Pre-sales Solutions Engineer", company: TILAL, location: "Riyadh", employmentType: "full_time", ...postedAgo(8), foundDaysAgo: 7, seen: true,
    description: english({
      about: "Tilal Health is hiring a pre-sales engineer to demo its platform to hospitals and clinic groups.",
      doing: ["Run product demos for hospital buyers.", "Answer technical questions during sales meetings.", "Write proposals with the sales team."],
      want: ["Three years in a customer-facing technical role.", "Strong presentation skills.", "Willingness to travel within the Kingdom."],
    }) },
  { title: "Frontend Engineer", company: MADAR, location: "Jeddah", employmentType: "full_time", ...postedAgo(9), foundDaysAgo: 8, seen: true,
    description: english({
      about: "Madar Digital Solutions is opening a Jeddah office and hiring its first frontend engineer there.",
      doing: ["Build web apps in React and TypeScript.", "Work with designers on a shared component library.", "Write tests for the screens you build."],
      want: ["Two years of frontend work.", "React and TypeScript.", "Care for accessibility."],
    }) },
];

// ---------------------------------------------------------------- jobs saved to the Tracker

// Saved from the Inbox and not applied to yet: the Tracker's "To review". One strong match with its posting, one in
// Arabic, one saved before it was scored or its posting read.
const SAVED: FixtureJob[] = [
  { title: "Integrations Engineer", company: "Wahat Systems", location: "Riyadh", salary: sar(12_000, 16_000), employmentType: "full_time", ...postedAgo(3), foundDaysAgo: 2, seen: true, savedDaysAgo: 0,
    score: fit(82, said("An integrations role that builds on the APIs you write now.", "دور في التكامل يبني على الواجهات البرمجية التي تكتبها الآن."), [
      said("REST APIs and Python, as you work now", "واجهات REST وPython كما تعمل الآن"),
      said("Hybrid in Riyadh, with a team of six", "هجين في الرياض مع فريق من ستة"),
    ], [said("Asks for experience with SAP, which you do not have", "يطلب خبرة في SAP وليست لديك")]),
    description: english({
      about: "Wahat Systems connects its customers' finance and logistics software to the tools they already use. Our integrations team in Riyadh is hiring a software engineer.",
      doing: ["Build connectors between our platform and customers' systems.", "Read API documentation and turn it into working code.", "Support customers when an integration breaks."],
      want: ["One to three years of software engineering experience.", "Python and REST APIs.", "Clear written English."],
      nice: ["Experience with ERP systems."],
      offer: ["Hybrid work, three days in the office.", "Paid certifications."],
    }) },
  { title: "مطور واجهات أمامية", company: "Zaytoun Commerce", location: "الرياض", employmentType: "full_time", ...postedAgo(5), foundDaysAgo: 4, seen: true, savedDaysAgo: 2, linkedin: true,
    score: fit(70, said("A frontend role with the tools you used on your last project.", "دور في الواجهات الأمامية بأدوات استخدمتها في مشروعك الأخير."), [
      said("React and TypeScript, which you know", "React وTypeScript اللذان تعرفهما"),
    ], [said("Asks for a portfolio of live sites", "يطلب معرض أعمال لمواقع منشورة")]),
    description: arabic({
      about: "تدير زيتون للتجارة متجرًا إلكترونيًا يخدم آلاف العملاء. نبحث عن مطور واجهات أمامية ينضم إلى فريق المتجر في الرياض.",
      doing: ["تطوير صفحات المتجر بلغة TypeScript وReact.", "تحسين سرعة الصفحات وسهولة استخدامها.", "التعاون مع المصممين لتنفيذ التصاميم بدقة."],
      want: ["خبرة سنتين في تطوير الواجهات.", "معرفة بإتاحة المحتوى لجميع المستخدمين.", "القدرة على العمل ضمن فريق."],
    }) },
  { title: "Junior Data Scientist", company: "Safar Auto", location: "Riyadh", ...postedAgo(6), foundDaysAgo: 5, seen: true, savedDaysAgo: 4 },
];

// Jobs the person has gone on to apply for: each is a row in their tracker file, matched to the job it came from.
const WITH_ROW: FixtureJob[] = [
  { title: "Junior AI Engineer", company: "الأفق للتحليلات", location: "الرياض", salary: sar(10_000, 13_000), employmentType: "full_time", ...postedAgo(8), foundDaysAgo: 7, seen: true, savedDaysAgo: 2, linkedin: true,
    score: fit(77, said("A junior AI role that matches your stage and your projects.", "دور مبتدئ في الذكاء الاصطناعي يناسب مرحلتك ومشاريعك."), [
      said("Entry level, as you are looking for", "مستوى مبتدئ كما تبحث"),
      said("Uses Python and PyTorch, which you know", "يستخدم Python وPyTorch اللذين تعرفهما"),
    ], [said("Asks for strong Arabic NLP experience", "يطلب خبرة قوية في معالجة اللغة العربية")]),
    description: english({
      about: "We are looking for a junior AI engineer to join a small team that builds language models for Arabic text.",
      doing: ["Help prepare datasets and run experiments.", "Evaluate models on Arabic benchmarks.", "Write clear notes on what worked."],
      want: ["A degree in computer science or a related field.", "Projects in Python and PyTorch.", "Good written Arabic and English."],
    }) },
  { title: "Backend Developer", company: "Zaytoun Commerce", location: "Riyadh", salary: sar(12_000, 15_000), employmentType: "full_time", ...postedAgo(15), foundDaysAgo: 14, seen: true, savedDaysAgo: 10,
    score: fit(69, said("A backend role in the languages you use, in e-commerce.", "دور في الخلفية باللغات التي تستخدمها في التجارة الإلكترونية."), [
      said("Python and PostgreSQL", "Python وPostgreSQL"),
    ], [said("Wants experience with high traffic sites", "يريد خبرة في مواقع عالية الزيارات")]),
    description: english({
      about: "Zaytoun Commerce runs one of the larger online stores in the Kingdom. Our backend team is hiring a developer to work on orders and inventory.",
      doing: ["Build services for orders, inventory and delivery.", "Fix slow queries and flaky jobs.", "Review pull requests with the team."],
      want: ["Two years of backend experience.", "Python or Node.js.", "PostgreSQL."],
    }) },
  { title: "Python Developer", company: "Sidra Cloud", location: "Riyadh", salary: sar(13_000, 16_000), employmentType: "full_time", ...postedAgo(24), foundDaysAgo: 22, seen: true, savedDaysAgo: 20,
    score: fit(88, said("A Python role that fits what you do and what you want to learn.", "دور في Python يناسب ما تعمله وما تريد أن تتعلمه."), [
      said("Python and FastAPI, the core of your work", "Python وFastAPI، وهما أساس عملك"),
      said("Asks for the level you are at", "يطلب المستوى الذي أنت فيه"),
      said("A team that pairs on code, which you asked for", "فريق يعمل بالبرمجة الثنائية كما طلبت"),
    ], [said("Cloud deployment is a plus, and you have little", "النشر على السحابة ميزة إضافية وخبرتك فيها قليلة")]),
    description: english({
      about: "Sidra Cloud builds software that helps companies manage their cloud spending. Our product team in Riyadh is hiring a Python developer.",
      doing: ["Build features for our cost dashboard in Python and FastAPI.", "Write tests and review code with a pair.", "Talk to customers about what to build next."],
      want: ["One to three years of Python.", "A database such as PostgreSQL.", "A clear way of explaining your work."],
      offer: ["Pair programming and a mentor from day one.", "Hybrid work from Riyadh."],
    }) },
];

// Rows of the tracker file (job_search_tracker.csv): one drafted with a deadline, two applied to, one interview four days
// away, one rejection and one that never answered.
const TRACKER: FixtureApplication[] = [
  { company: "الأفق للتحليلات", role: "Junior AI Engineer", status: "drafted", daysAgo: 1, deadlineIn: 5 },
  { company: "Zaytoun Commerce", role: "Backend Developer", status: "applied", daysAgo: 9 },
  { company: "Safar Auto", role: "Junior Software Engineer", status: "applied", daysAgo: 16 },
  { company: "Sidra Cloud", role: "Python Developer", status: "interview", daysAgo: 21, noteDaysAgo: 4, interviewIn: 4 },
  { company: "Haraka Labs", role: "Junior Developer", status: "rejected", daysAgo: 38, noteDaysAgo: 30 },
  { company: "Dunes Robotics", role: "Software Engineer", status: "no_response", daysAgo: 52 },
];

// ---------------------------------------------------------------- preferences and rules

const passed = (title: string, company: string, location: string, reasons: FixtureSkip["reasons"], reviewed = true): FixtureSkip => ({ title, company, location, reasons, reviewed });
const SKIPS: FixtureSkip[] = [
  passed("Senior Backend Engineer", MIZAN, "Riyadh", ["seniority"]),
  passed("Lead Software Engineer", JADWAL, "Riyadh", ["seniority"]),
  passed("Principal Engineer, Platform", QIMMA, "Riyadh", ["seniority"]),
  passed("Software Engineer", TILAL, "Jeddah", ["location"]),
  passed("مهندس برمجيات", MADAR, "جدة", ["location"]),
  passed("Backend Engineer", BARQ, "Dammam", ["location"]),
  passed("QA Engineer", JADWAL, "Riyadh", ["role_type"]),
  passed("Manual QA Tester", MIZAN, "Riyadh", ["role_type"]),
  passed("Support Engineer", TILAL, "Riyadh", ["role_type"], false),
];
const RULES: FixtureRule[] = [
  { phrase: said("Fewer senior and lead roles", "مناصب أقل بمسمى أول أو قيادي"), match: { title: ["senior", "lead", "principal", "أول", "قائد"] }, state: "approved" },
  { phrase: said("Fewer IT support roles", "وظائف أقل في دعم تقنية المعلومات"), match: { title: ["it support", "helpdesk", "دعم فني"] }, state: "approved", enabled: false },
  { phrase: said("Fewer roles in Jeddah", "وظائف أقل في جدة"), match: { location: ["Jeddah", "جدة"] }, state: "proposed" },
  { phrase: said("Fewer testing roles", "وظائف اختبار أقل"), match: { title: ["qa", "tester", "اختبار"] }, state: "proposed" },
];

// What the made-up person told setup they want.
const WANTS = {
  roles: ["AI Engineer", "Software Engineer", "Machine Learning Engineer", "Backend Engineer", "مهندس برمجيات"],
  experience: ["entry", "mid"],
  workModes: ["onsite", "hybrid"],
  employmentTypes: ["full_time"],
  locations: { allowed: ["Riyadh"] },
  salaryMin: { amount: 9_000, currency: "SAR", period: "month" },
  excludeTitleTerms: ["sales", "مبيعات"],
  graduatePrograms: true,
  tamheer: true,
};

// ---------------------------------------------------------------- the scenario

const CHOICE = { runtime: "claude", model: "sonnet", effort: null } as const;

export const SHOWCASE_JOBS = [...INBOX, ...SAVED, ...WITH_ROW];

export const SHOWCASE: FixtureOptions = {
  ranHoursAgo: 2,
  followed: FOLLOWED,
  history: HISTORY,
  found: FOUND,
  linkedin: true,
  suggestedHoursAgo: 3,
  suggestions: SUGGESTIONS,
  inbox: SHOWCASE_JOBS,
  scoring: CHOICE,
  tracker: TRACKER,
  skips: SKIPS,
  rules: RULES,
  // Marked all seen yesterday, so the New group is the five found by the latest look.
  prefs: WANTS,
};

// ---------------------------------------------------------------- Tailor CV

// Tailor CV on one more job, for the made-up person of server/cv/sample.ts: the first CV, a change asked for in the chat,
// then one question of the interview with its answer waiting to be saved. CV_SAID is what the person writes.
const CV_JOB = sampleJob();
export const CV_JOB_ID = "url:https://jobs.example.com/postings/1";
export const CV_SAID: Record<Lang, [string, string]> = {
  en: ["Make it shorter", "Yes, I packaged and deployed my BudgetBuddy app with it"],
  ar: ["اجعلها أقصر", "نعم، جهّزت به تطبيقي BudgetBuddy ونشرته"],
};
const CV_REPLIES: Record<Lang, [string, string, string, string]> = {
  en: ["I shortened the summary.", "Happy to.", "This job asks for Docker and CI/CD. Have you used Docker, at work or on a project of your own?", "Good, that counts. I wrote it down for you to check."],
  ar: ["اختصرت النبذة.", "بكل سرور.", "تطلب هذه الوظيفة Docker وCI/CD. هل استخدمت Docker في عمل أو في مشروع خاص بك؟", "جيد، هذا يُحسب لك. كتبته لتراجعه."],
};

export function showcaseCv(lang: Lang): FixtureOptions {
  const [shorter, sure, question, noted] = CV_REPLIES[lang];
  const none = { reply: "", changes: [], facts: [], question: "" };
  const turns = [
    { ...none, reply: shorter, changes: [{ do: "summary", section: "", id: "", text: "Software engineer with 4 years of experience building React and TypeScript web applications.", items: [], groups: [], choice: "auto", remember: false }] },
    { ...none, reply: sure, question },
    { ...none, reply: noted, facts: [{ kind: "bullet", section: "projects", id: "p1", field: "", category: "", text: "Packaged and deployed the app with Docker", fields: [] }] },
  ];
  return {
    ...SHOWCASE,
    inbox: [{ title: CV_JOB.title, company: CV_JOB.company, location: CV_JOB.location, description: CV_JOB.description, employmentType: "full_time", ...postedAgo(1), foundDaysAgo: 0 }, ...SHOWCASE_JOBS],
    cv: async ({ system }) => ({
      answer: system.startsWith("You convert") ? sampleCv() : system.includes("You help a candidate") ? (turns.shift() ?? none) : TAILORED,
      usage: { model: "fake", costUsd: 0, tokensIn: 0, tokensOut: 0 },
    }),
  };
}

// ---------------------------------------------------------------- the walkthrough

// The walkthrough tells one search in two parts, each on a server of its own (scripts/showcase.ts):
//   first run: nothing in the Inbox yet; a check finds five jobs, the AI scores them, and the person saves one and moves it along;
//   a month in: the same person later, with many applications in every stage, to show what the Tracker becomes.
// Both are made up and share the strongest job, so the second part's Interview is the first part's save.

// The jobs the first run's check finds: five of the Inbox's, left out of the Inbox beforehand and handed to the check by
// the companies' own sources. The AI scores them one after another as the check ends.
const ARRIVING = new Set([AI_ENGINEER, JUNIOR_BACKEND, SOFTWARE_AR, ML_ENGINEER]);
const FRONTEND_JOB: FixtureJob = { title: FRONTEND, company: BARQ, location: "Riyadh", linkedin: true, employmentType: "full_time", ...postedAgo(1), foundDaysAgo: 0, score: FRONTEND_FIT, description: FRONTEND_POSTING };
// The Frontend Developer is the fifth: the one the person removes, and the app learns from.
const ARRIVALS = [...INBOX.filter((j) => ARRIVING.has(j.title)), FRONTEND_JOB];
const ARRIVAL_SCORES = Object.fromEntries(ARRIVALS.map((j) => [j.title, j.score!]));

// A check that reads each company in turn, `delayMs` each, and gives the arrivals to the company they belong to.
function arrivalSources(delayMs: number): Source[] {
  return FOLLOWED.map((c): Source => ({
    name: `company:${c.name}`,
    run: async () => {
      await Bun.sleep(delayMs);
      const postings = ARRIVALS.filter((j) => j.company === c.name).map((j, n) => ({
        source: `company:${c.name}`,
        url: `https://${new URL(c.careers_url).host}/careers/${n + 1}`,
        company: c.name,
        title: j.title,
        location: j.location ?? null,
        postedAt: new Date(Date.now() - (j.postedDaysAgo ?? 0) * 86_400_000).toISOString().slice(0, 10),
        salaryText: j.salary?.text ?? null,
        salaryMin: j.salary?.min ?? null,
        salaryMax: j.salary?.max ?? null,
        salaryCurrency: j.salary?.currency ?? null,
        salaryPeriod: j.salary?.period ?? null,
        employmentType: j.employmentType ?? null,
        description: j.description ?? null,
      }));
      return { kind: "ok", postings };
    },
  }));
}

// First run: six companies followed and an AI chosen, nothing found yet, nothing tracked. The check reads each company
// for `delayMs` and then the AI scores each arrival for `scoreMs`.
export function showcaseFirstRun(delayMs = 800, scoreMs = 800): { options: FixtureOptions; sources: () => Source[] } {
  return {
    options: {
      ...SHOWCASE, ranHoursAgo: undefined, history: undefined, suggestedHoursAgo: undefined, inbox: [], tracker: undefined, skips: [], rules: [],
      prefs: FILM_WANTS, scorer: { delayMs: scoreMs, scores: ARRIVAL_SCORES },
    },
    sources: () => arrivalSources(delayMs),
  };
}

// A month in: the strongest job of the first run is now an application with its interview set, among applications in
// every stage, and the Inbox of the search above without the job that was saved.
const MANY_ROWS: FixtureApplication[] = [
  { company: QIMMA, role: AI_ENGINEER, status: "interview", daysAgo: 12, noteDaysAgo: 2, interviewIn: 5 },
  { company: "Nabd Health", role: "Data Engineer", status: "offer", daysAgo: 34, noteDaysAgo: 2 },
  { company: "Hadaf Systems", role: "Junior ML Engineer", status: "interview", daysAgo: 19, noteDaysAgo: 3, interviewIn: 2 },
  { company: "Khayal Studio", role: "Backend Developer", status: "applied", daysAgo: 6 },
  { company: "Rimal Works", role: "Software Engineer", status: "applied", daysAgo: 11 },
  { company: "Najm Mobility", role: "Python Developer", status: "drafted", daysAgo: 2, deadlineIn: 4 },
];

// What the walkthrough's person chose in Preferences, as a junior developer would: places in the order they would take them
// (a city, its region, then home), and jobs that are a job or an internship.
const FILM_WANTS = {
  ...WANTS,
  employmentTypes: ["full_time", "internship"],
  locations: { allowed: ["Dammam", "Eastern Province", "Riyadh"] },
};

// What the app learned from what they removed: three frontend jobs. The first two they removed without saying why, the third
// with "Not this kind of role" (the one the first run shows), so server/learn.ts weighs them 1 + 1 + 2, the four it needs, and
// proposes a rule for the title word they share. Nothing here says so: the app's own code makes the proposal when Preferences opens.
const FILM_SKIPS: FixtureSkip[] = [
  ...SKIPS.filter((s) => s.location !== "Dammam").map((s) => ({ ...s, reviewed: true })),
  passed("Frontend Developer", "Sahab Digital", "Riyadh", ["other"]),
  passed("Frontend Engineer, React", "Noor Retail", "Riyadh", ["other"]),
  passed(FRONTEND, BARQ, "Riyadh", ["role_type"]),
];
// The person's own rules only: the proposals of the pictures' search are the AI's, and this film is about the app's.
const FILM_RULES = RULES.filter((r) => r.state === "approved");

// Two more frontend jobs still in the Inbox, so the rule the person accepts has jobs to set aside.
const FRONTEND_MORE: FixtureJob[] = [
  { title: "Frontend Developer, Web", company: JADWAL, location: "Riyadh", salary: sar(11_000, 14_000), employmentType: "full_time", ...postedAgo(3), foundDaysAgo: 3, seen: true,
    score: fit(58, said("A web frontend role with the tools you know.", "دور في واجهات الويب بأدوات تعرفها."), [said("React and TypeScript, which you know", "React وTypeScript اللذان تعرفهما")], [said("Mostly screens, little backend", "معظمه شاشات وقليل من الخلفية")]),
    description: english({ about: "Jadwal Logistics is hiring a frontend developer for its planning tools.", doing: ["Build planning screens in React.", "Test what you build."], want: ["Two years of frontend work.", "React and TypeScript."] }) },
  { title: "Frontend Engineer, Checkout", company: MIZAN, location: "Riyadh", salary: sar(12_000, 15_000), employmentType: "full_time", ...postedAgo(4), foundDaysAgo: 4, seen: true,
    score: fit(56, said("A frontend role for the checkout of a payments app.", "دور في الواجهات الأمامية لصفحة الدفع في تطبيق مدفوعات."), [said("TypeScript, which you use", "TypeScript الذي تستخدمه")], [said("React is the main tool, and you have little of it", "React هو الأداة الرئيسية وخبرتك فيه قليلة")]),
    description: english({ about: "Mizan Pay is hiring a frontend engineer to own its merchant checkout.", doing: ["Build checkout screens in React.", "Work with the payments team."], want: ["Two years of frontend work.", "React and TypeScript."] }) },
];

export function showcaseManyJobs(): FixtureOptions {
  const strongest: FixtureJob = { ...INBOX.find((j) => j.title === AI_ENGINEER)!, foundDaysAgo: 12, seen: true, savedDaysAgo: 12 };
  return {
    ...SHOWCASE,
    inbox: [...SHOWCASE_JOBS.filter((j) => j.title !== AI_ENGINEER), ...FRONTEND_MORE, strongest],
    tracker: [...MANY_ROWS, ...TRACKER],
    skips: FILM_SKIPS,
    rules: FILM_RULES,
    prefs: FILM_WANTS,
  };
}
