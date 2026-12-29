import type { AuthResponse, AuthUser } from "@xueyu/shared";
import { apiRequest } from "../../../shared/api/client.js";

export function registerApi(input: {
  email?: string;
  phone?: string;
  password: string;
  displayName?: string;
}): Promise<AuthResponse> {
  return apiRequest<AuthResponse>("/api/v1/auth/register", { method: "POST", body: input });
}

export function loginApi(input: { account: string; password: string }): Promise<AuthResponse> {
  return apiRequest<AuthResponse>("/api/v1/auth/login", { method: "POST", body: input });
}

export function meApi(token: string): Promise<{ user: AuthUser }> {
  return apiRequest<{ user: AuthUser }>("/api/v1/auth/me", { token });
}
