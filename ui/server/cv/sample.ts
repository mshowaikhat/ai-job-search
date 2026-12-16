// A made-up person's CV, profile, job and tailored answer, for the tests and for trying the CV screens out. Everyone and everything in it is fictional.
import { normalizeCv, type Cv, type CvJob, type Tailored } from "./model.ts";

export const sampleCv = (): Cv => normalizeCv({
  contact: { name: "Alex Morgan", headline: "Software Engineer", email: "alex.morgan@example.com", phone: "+1 555 0100", location: "Remote", links: "github.com/alexmorgan-example" },
  summary: "Software engineer with 4 years of experience building web applications and internal tools. Enjoys clean UI, fast APIs and mentoring junior developers.",
  experience: [
    {
      id: "exp1", title: "Software Engineer", company: "Brightline Analytics", location: "Remote", dates: "Mar 2022 – Present",
      bullets: [
        "Built a customer dashboard in React and TypeScript used by 12,000 monthly users",
        "Designed REST APIs in Node.js/Express backed by PostgreSQL",
        "Cut page load time by 40% by code-splitting and caching API responses",
        "Set up CI with GitHub Actions and wrote unit tests with Jest",
        "Mentored 2 junior developers through code reviews and pairing",
      ],
    },
    {
      id: "exp2", title: "Junior Web Developer", company: "Pixel & Pine Studio", location: "Lisbon", dates: "Jun 2020 – Feb 2022",
      bullets: ["Developed responsive marketing sites for 15+ clients with HTML, CSS and JavaScript", "Integrated Stripe payments into two e-commerce sites", "Maintained WordPress sites and custom PHP plugins"],
    },
    {
      id: "exp3", title: "IT Support Assistant (part-time)", company: "City University", location: "Lisbon", dates: "Sep 2018 – May 2020",
      bullets: ["Resolved 30+ hardware and software tickets per week", "Wrote Python scripts to automate lab computer setup"],
    },
  ],
  projects: [
    { id: "p1", name: "BudgetBuddy", tech: "React Native, Firebase", link: "github.com/alexmorgan-example/budgetbuddy", dates: "2023", bullets: ["Personal finance mobile app with 1,500 downloads", "Implemented offline sync and push notifications"] },
    { id: "p2", name: "Open-source contributor", tech: "TypeScript", dates: "2021 – Present", bullets: ["Contributed 20+ merged PRs to a popular date-picker library"] },
    { id: "p3", name: "Home lab", tech: "Linux, Raspberry Pi", dates: "2019", bullets: ["Self-hosted media server and network-wide ad blocker"] },
  ],
  leadership: [
    { id: "ld1", role: "President", organization: "City University Coding Society", location: "Lisbon", dates: "Sep 2019 – May 2020", bullets: ["Led a 6-person committee and grew membership from 40 to 150 students", "Organised the university's first 24-hour hackathon with 3 sponsors"] },
  ],
  volunteering: [{ id: "v1", role: "Volunteer Coding Mentor", organization: "Code for Kids", location: "Remote", dates: "Jan 2021 – Present", bullets: ["Mentor 8 teenagers a term in HTML, CSS and JavaScript basics"] }],
  education: [{ id: "ed1", degree: "BSc Computer Science", school: "City University", location: "Lisbon", dates: "2016 – 2020", details: ["Graduated with honours (GPA 3.7/4.0)", "Thesis: Real-time collaborative text editing"] }],
  skills: [
    { id: "s1", category: "Languages", items: ["JavaScript", "TypeScript", "Python", "PHP", "SQL"] },
    { id: "s2", category: "Frameworks", items: ["React", "Node.js", "Express"] },
    { id: "s3", category: "Tools", items: ["Git", "PostgreSQL", "Jest", "Figma"] },
  ],
  certifications: [{ id: "c1", name: "AWS Certified Cloud Practitioner", issuer: "Amazon Web Services", date: "2023" }],
  courses: [{ id: "co1", name: "Testing JavaScript Applications", provider: "Frontend Masters", date: "2024" }],
  awards: [{ id: "a1", name: "Best Use of Data, Lisbon Hackathon", issuer: "Lisbon Tech Week", date: "2022" }],
  languages: [{ id: "l1", name: "English", level: "Fluent" }, { id: "l2", name: "Portuguese", level: "Native" }],
  interests: [{ id: "i1", name: "Trail running" }, { id: "i2", name: "Photography" }],
});

export const sampleJob = (): CvJob => ({
  company: "Northwind Labs", location: "Riyadh", research: null,
  title: "Frontend Engineer",
  description: `We're hiring a Frontend Engineer to build our B2B analytics product.

Requirements:
- 3+ years building production web apps with React and TypeScript
- Strong CSS skills and an eye for detail
- Experience with automated testing (Jest, Playwright or Cypress)
- Experience with Docker and CI/CD pipelines
- Comfortable working with REST or GraphQL APIs

Nice to have:
- Next.js
- Data visualisation (D3, charts)
- Experience mentoring other engineers`,
});

// What the AI answers for them. Docker and GraphQL are what the job asks for and they never mentioned.
export const TAILORED: Tailored = {
  summary: "Software engineer with 4 years of experience building React and TypeScript web applications, from customer dashboards to the REST APIs behind them.",
  experience: [
    {
      id: "exp1",
      bullets: [
        "Built a customer dashboard in React and TypeScript used by 12,000 monthly users",
        "Cut page load time by 40% by code-splitting and caching API responses",
        "Designed REST APIs in Node.js/Express backed by PostgreSQL",
        "Set up CI with GitHub Actions and wrote unit tests with Jest",
        "Mentored 2 junior developers through code reviews and pairing",
      ],
    },
    { id: "exp2", bullets: ["Developed responsive marketing sites for 15+ clients with HTML, CSS and JavaScript", "Integrated Stripe payments into two e-commerce sites"] },
  ],
  projects: [
    { id: "p1", bullets: ["Personal finance mobile app with 1,500 downloads", "Implemented offline sync and push notifications"] },
    { id: "p2", bullets: ["Contributed 20+ merged PRs to a popular date-picker library"] },
  ],
  leadership: [], volunteering: [], education: [{ id: "ed1", bullets: ["Graduated with honours (GPA 3.7/4.0)"] }],
  certifications: ["c1"], courses: ["co1"], awards: ["a1"], publications: [], interests: [],
  skills: [
    { category: "Languages", items: ["TypeScript", "JavaScript", "SQL"] }, { category: "Frameworks", items: ["React", "Node.js", "Express"] }, { category: "Tools", items: ["Git", "Jest", "PostgreSQL"] },
  ],
  skillsAnalysis: {
    matched: ["React", "TypeScript", "CSS", "Jest", "REST"], impliedButUnlisted: ["CI/CD"],
    missing: [
      { skill: "Docker", importance: "required", tip: "The job asks for Docker and CI/CD pipelines" },
      { skill: "GraphQL", importance: "nice-to-have", tip: "REST or GraphQL APIs" },
    ],
  },
  atsKeywords: [
    { keyword: "React", importance: "critical" }, { keyword: "TypeScript", importance: "critical" }, { keyword: "CSS", importance: "critical" }, { keyword: "Jest", importance: "important" },
    { keyword: "Docker", importance: "critical" }, { keyword: "REST", importance: "important" }, { keyword: "GraphQL", importance: "important" }, { keyword: "CI/CD", importance: "important" },
  ],
  notes: [],
};

// Their profile as /setup writes it.
export const PROFILE = `---
framework_version: 1.2.0
---

# Candidate Profile

## Identity
- **Name:** Alex Morgan
- **Location:** Remote
- **Phone:** +1 555 0100
- **Email:** alex.morgan@example.com
- **GitHub:** [YOUR_GITHUB_URL]
- **Status:** Employed

### Languages

| Language | Level | Notes |
|----------|-------|-------|
| English | Fluent | |
| Portuguese | Native | |

## Education

| Degree | Period | Institution | Key Topics |
|--------|--------|-------------|------------|
| BSc Computer Science | 2016 - 2020 | City University | Real-time collaborative text editing |

## Professional Experience

### Software Engineer - Brightline Analytics (Mar 2022 - Present)
Remote
- Built a customer dashboard in React and TypeScript used by 12,000 monthly users
- Set up CI with GitHub Actions and wrote unit tests with Jest

### Junior Web Developer - Pixel & Pine Studio (Jun 2020 - Feb 2022)
Lisbon
- Integrated Stripe payments into two e-commerce sites

## Independent Projects
- **BudgetBuddy**: Personal finance mobile app with 1,500 downloads
- **Open-source contributor**: Contributed 20+ merged PRs to a popular date-picker library

## Technical Skills

### Programming & ML
- React, TypeScript, Node.js

### Software & Tools
- Git, PostgreSQL, Jest

## Awards
- Best Use of Data, Lisbon Hackathon (2022)

## References

More references available upon request.
`;
