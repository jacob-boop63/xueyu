import type { AuthUser, LoginInput, RegisterInput } from "@xueyu/shared";
import { hashPassword, verifyPassword } from "@xueyu/shared";
import { AppError } from "../../lib/errors.js";

/**
 * 用户存储接口（Prisma 实现 / 内存测试实现共用），便于单测与后续换成其他存储。
 */
export interface UserRecord {
  id: string;
  email: string | null;
  phone: string | null;
  passwordHash: string;
  displayName: string;
  createdAt: Date;
}

export interface UserStore {
  findByEmail(email: string): Promise<UserRecord | null>;
  findByPhone(phone: string): Promise<UserRecord | null>;
  findById(id: string): Promise<UserRecord | null>;
  create(data: {
    email: string | null;
    phone: string | null;
    passwordHash: string;
    displayName: string;
  }): Promise<UserRecord>;
}

export function toAuthUser(u: UserRecord): AuthUser {
  return {
    id: u.id,
    email: u.email,
    phone: u.phone,
    displayName: u.displayName,
    createdAt: u.createdAt.toISOString(),
  };
}

/**
 * 认证服务：注册 / 登录 / 查询当前用户。
 * 安全要点：
 * - 密码只存 bcrypt 哈希，永不回传/记录明文
 * - 登录失败统一返回「账号或密码错误」，不区分邮箱是否存在（防账号枚举）
 * - 注册时邮箱和手机号都查重，但错误文案只提示该账号已被注册
 */
export class AuthService {
  constructor(private readonly users: UserStore) {}

  async register(input: RegisterInput): Promise<AuthUser> {
    // token 由路由层用 JWT 签发（service 不依赖 HTTP 层）
    const email = input.email?.toLowerCase() ?? null;
    const phone = input.phone ?? null;

    if (email && (await this.users.findByEmail(email))) {
      throw AppError.conflict("该邮箱已注册，请直接登录");
    }
    if (phone && (await this.users.findByPhone(phone))) {
      throw AppError.conflict("该手机号已注册，请直接登录");
    }

    const passwordHash = await hashPassword(input.password);
    const created = await this.users.create({
      email,
      phone,
      passwordHash,
      displayName: input.displayName?.trim() || defaultDisplayName(email, phone),
    });
    return toAuthUser(created);
  }

  async login(input: LoginInput): Promise<AuthUser> {
    const account = input.account.trim();
    const isEmail = account.includes("@");
    const record = isEmail
      ? await this.users.findByEmail(account.toLowerCase())
      : await this.users.findByPhone(account);

    // 统一错误文案，避免枚举账号
    if (!record) throw AppError.unauthorized("账号或密码错误");
    const ok = await verifyPassword(input.password, record.passwordHash);
    if (!ok) throw AppError.unauthorized("账号或密码错误");
    return toAuthUser(record);
  }

  async getById(id: string): Promise<AuthUser> {
    const record = await this.users.findById(id);
    if (!record) throw AppError.notFound("用户不存在");
    return toAuthUser(record);
  }
}

function defaultDisplayName(email: string | null, phone: string | null): string {
  if (email) return email.split("@")[0] ?? "同学";
  if (phone) return `用户${phone.slice(-4)}`;
  return "同学";
}
