/**
 * Access-tier presentation metadata (سطح‌های دسترسی) shared by the
 * settings section and the chat composer's tier menu, so labels and
 * hints stay identical in both places. Icons are component-free names
 * resolved by each screen (lucide components differ per file import).
 */
import type { AiAccessTier } from '../ai/types';

export interface TierMeta {
  label: string;
  hint: string;
  /**
   * Short risk line shown with the tier, strongest for full: with no
   * confirmation prompts, a crafted file name or file content can
   * steer the model into destructive or outward actions.
   */
  riskLabel: string;
  /** Icon key understood by the screens rendering the menu. */
  icon: 'shield' | 'bot' | 'zap';
}

export const TIER_META: Record<AiAccessTier, TierMeta> = {
  strict: {
    label: 'سخت‌گیر',
    hint: 'هر ویرایش، خروجی و ارسال اطلاعات (جست‌وجو، کارها و متن فایل) با تأیید شما',
    riskLabel: 'کم‌خطرترین سطح؛ هیچ کاری بدون تأیید شما انجام نمی‌شود.',
    icon: 'shield',
  },
  auto: {
    label: 'خودکار',
    hint: 'حذف و ارسال، ویرایش گروهی و انتقال به سطل، دسترسی، و نخستین ارسال اطلاعات و محتوای فایل در هر پیام با تأیید شما',
    riskLabel: 'ویرایش‌های ساده بدون پرسش انجام می‌شوند؛ مراقب دستورهای پنهان در نام یا متن فایل باشید.',
    icon: 'bot',
  },
  full: {
    label: 'دسترسی کامل',
    hint: 'بدون پرسش در برنامه؛ فقط پنجره‌های خود سیستم می‌آیند',
    riskLabel: 'خطرناک: حذف، ارسال و همگام‌سازی بدون تأیید شما هم انجام می‌شود؛ دستور پنهان در نام یا متن فایل می‌تواند مدل را گمراه کند.',
    icon: 'zap',
  },
};

export const TIER_ORDER: readonly AiAccessTier[] = ['strict', 'auto', 'full'];

/** Risk line for a tier (see `TierMeta.riskLabel`). */
export function tierRiskLabel(tier: AiAccessTier): string {
  return TIER_META[tier].riskLabel;
}

/**
 * Disclosure for OpenRouter runs: requests go to OpenRouter, which
 * routes them to the model's hosting provider; that provider may
 * process and log the request (chat text, tool results, file parts).
 */
export const OPENROUTER_ROUTING_NOTICE_FA =
  'با OpenRouter گفتگو به ارائه‌دهندهٔ مدل می‌رود و ممکن است روی سرورهای آن پردازش و ثبت شود.';

/**
 * Disclosure for the dedicated title model: when one is configured,
 * the first message text of a new chat is sent to that model's
 * provider as well, separate from the main conversation model.
 */
export const TITLE_MODEL_NOTICE_FA =
  'اگر مدل ساخت عنوان تنظیم شده باشد، متن پیام اول هر گفتگو برای ساخت عنوان به ارائه‌دهندهٔ آن مدل هم ارسال می‌شود.';
