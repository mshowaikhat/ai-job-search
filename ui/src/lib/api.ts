// The UI's only door to the server. Every function here throws NotAvailableError until the server API lands,
// so each button already calls the function it will keep, and a person sees a toast instead of nothing.

export class NotAvailableError extends Error {
  constructor(what: string) {
    super(`${what}: not available yet`);
    this.name = "NotAvailableError";
  }
}

export type Status = {
  followedCompanies: number;
  linkedin: boolean;
  newJobs: number;
  lastRun: { at: string; ok: boolean } | null;
};

export type CompanySuggestion = {
  name: string;
  careersUrl: string;
  openInKsa: number;
  matching: number;
  checkedAt: string;
};

export async function getStatus(): Promise<Status> {
  throw new NotAvailableError("getStatus");
}

export async function runRefresh(): Promise<void> {
  throw new NotAvailableError("runRefresh");
}

export async function suggestCompanies(): Promise<CompanySuggestion[]> {
  throw new NotAvailableError("suggestCompanies");
}

export async function addCompany(nameOrCareersUrl: string): Promise<void> {
  throw new NotAvailableError(`addCompany(${nameOrCareersUrl})`);
}
