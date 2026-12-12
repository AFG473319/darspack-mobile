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
    hint: 'فقط وقتی مطمئن نیست می‌پرسد؛ حذف قطعی و ارسال همیشه با تأیید',
    icon: 'bot',
  },
  full: {
    label: 'دسترسی کامل',
    hint: 'بدون پرسش؛ فقط پنجره‌های خود سیستم می‌آیند',
    icon: 'zap',
  },
};

export const TIER_ORDER: readonly AiAccessTier[] = ['strict', 'auto', 'full'];
