export type ProviderId = "openai" | "anthropic" | "google";

export interface Settings {
  provider: ProviderId;
  apiKey: string;
  baseUrl: string;
  model: string;
  language: string;
}

export interface SafeConfig {
  configured: boolean;
  hasKey: boolean;
  provider: ProviderId;
  model: string;
  language: string;
}

export interface Story {
  id: string;
  title: string;
  url: string | null;
  hnUrl: string;
  domain: string;
  points: number | null;
  commentCount: number | null;
  selfText: string | null;
}

export interface ArticlePayload {
  html: string;
  finalUrl: string;
  contentType: string;
}
