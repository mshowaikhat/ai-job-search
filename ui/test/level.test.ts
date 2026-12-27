// What a posting's own words say of the level it wants (server/level.ts): the fewest years of experience it asks for, and
// that it is for fresh graduates. Read by code, for a posting no AI has read. Unsure is null.
import { describe, expect, test } from "bun:test";
import { forGraduates, yearsStated } from "../server/level.ts";

describe("the years a posting asks for", () => {
  test.each([
    ["5+ years of experience in software development", 5],
    ["3 to 5 years of relevant experience", 3],
    ["3-5 years' experience as a data engineer", 3],
    ["Minimum of 4 years in a similar role", 4],
    ["At least seven (7) years of professional experience", 7],
    ["Between 4 and 6 years of work experience", 4],
    ["Experience: 6 years", 6],
    ["Experience\n5 - 7 years", 5],
    ["Must have more than 5 years of hands-on experience.", 5],
    ["+3 years experience with Python", 3],
    ["6+ years of experience in industry, with a minimum of 2+ years in a similar role", 6],
    ["Minimum 10 years of experience in analysis, preferably in banking", 10],
    ["0-4 years of experience. Fresh graduates are welcome.", 0],
    ["Up to 2 years of experience", 0],
    ["Bachelor's with 5 years of experience, or Master's with 3 years of experience", 3],
    ["خبرة لا تقل عن 3 سنوات في مجال البرمجيات", 3],
    ["خبرة من ٣ إلى ٥ سنوات", 3],
    ["خمس سنوات خبرة على الأقل", 5],
    ["خبرة سنتين في تحليل البيانات", 2],
    ["سنوات الخبرة: 4 سنوات", 4],
    ["خبرة لا تزيد عن سنتين", 0],
    ["خبرة ٠ - ٢ سنوات", 0],
  ])("%p is %p", (text, years) => {
    expect(yearsStated(text)).toBe(years);
  });

  test.each([
    ["no text", null],
    ["the age of the company", "With over 30 years of experience, we build bridges."],
    ["the company's own past", "Our team brings 12 years of experience to every client."],
    ["a contract's length", "This is a 2 years contract. Experience with SQL is needed."],
    ["a programme's length", "A 2-year rotational program that gives you hands-on experience."],
    ["a time to come", "You will lead a team within 3 years and gain experience."],
    ["a time gone by", "Graduated in the last 3 years, with some experience in SQL."],
    ["a preference", "5 years of experience is preferred."],
    ["a list of what is only preferred", "Requirements:\nA degree in computing\nPreferred qualifications:\n5+ years of experience in cloud"],
    ["a plus", "Nice to have: 4+ years of experience with Kafka"],
    ["years beside a welcome to graduates", "4 years of experience. Fresh graduates are welcome to apply."],
    ["one skill for a year and another for five", "1 year of experience with AWS. 5 years of experience in software."],
    ["a time in months", "An experienced engineer able to work alone (13 months to 3 years)"],
    ["an age", "You must be at least 21 years old. Experience with SQL."],
    ["a time in Arabic", "عقد لمدة سنتين مع خبرة عملية"],
    ["a company's age in Arabic", "تأسست الشركة قبل 20 سنة ولديها خبرة واسعة"],
    ["a preference in Arabic", "يفضل خبرة 3 سنوات"],
    ["a welcome in Arabic", "خبرة 3 سنوات، ونرحب بحديثي التخرج"],
  ])("%s says nothing", (_, text) => {
    expect(yearsStated(text)).toBeNull();
  });
});

describe("a job for fresh graduates", () => {
  test.each([
    ["Database Associate - Fresh Graduate", null],
    ["Graduate Development Program", null],
    ["Data Analyst", "We welcome fresh graduates."],
    ["Data Analyst", "Open to recent university graduates in computing."],
    ["محلل بيانات", "الوظيفة متاحة لحديثي التخرج"],
  ])("%p, %p", (title, text) => {
    expect(forGraduates(title, null, text)).toBe(true);
  });

  test("and one read from the company's own graduate door", () => {
    expect(forGraduates("Operations Engineer", "graduate", null)).toBe(true);
  });

  test.each([
    ["Data Analyst", "A Bachelor's degree is required."],
    ["Data Analyst", "You will mentor fresh graduates."],
    ["Data Analyst", "This role is not suitable for fresh graduates."],
    ["Data Analyst", "Fresh graduates will not be considered."],
    ["Senior Data Analyst", "Fresh graduates are welcome."],
    ["Graduate Program Manager", null],
    ["محلل بيانات", "لا تناسب حديثي التخرج"],
  ])("but not %p, %p", (title, text) => {
    expect(forGraduates(title, null, text)).toBe(false);
  });
});
