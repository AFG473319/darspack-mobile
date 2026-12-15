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
  /** Icon key understood by the screens rendering the menu. */
  icon: 'shield' | 'bot' | 'zap';
}

export const TIER_META: Record<AiAccessTier, TierMeta> = {
  strict: {
    label: 'سخت‌گیر',
    hint: 'هر ویرایش و هر خروجی با تأیید شما',
    icon: 'shield',
  },
  auto: {
    label: 'خودکار',
    hint: 'حذف و ارسال، ویرایش گروهی و انتقال به سطل، دسترسی و نخستین خواندن محتوای فایل با تأیید شما',
    icon: 'bot',
  },
  full: {
    label: 'دسترسی کامل',
    hint: 'بدون پرسش در برنامه؛ فقط پنجره‌های خود سیستم می‌آیند',
    icon: 'zap',
  },
};

export const TIER_ORDER: readonly AiAccessTier[] = ['strict', 'auto', 'full'];
