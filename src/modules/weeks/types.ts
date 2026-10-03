import type { DateOnly } from '@/shared/dates';
import type { PeriodStatus } from '@/shared/ui';

export const BLOCK_TYPES = [
  'PARAGRAPH',
  'HEADING',
  'BULLET_LIST',
  'NUMBERED_LIST',
  'IMAGE',
  'GALLERY',
  'ATTACHMENT',
  'LINK',
  'SEPARATOR',
  'CALLOUT',
  'QUOTE',
] as const;

export type BlockType = (typeof BLOCK_TYPES)[number];

/** What each block is called on screen: the editor's palette, the version diff. */
export const BLOCK_LABELS: Record<BlockType, string> = {
  PARAGRAPH: 'Texto',
  HEADING: 'Título',
  BULLET_LIST: 'Lista',
  NUMBERED_LIST: 'Lista numerada',
  CALLOUT: 'Aviso',
  QUOTE: 'Cita',
  LINK: 'Enlace',
  SEPARATOR: 'Separador',
  IMAGE: 'Imagen',
  GALLERY: 'Galería',
  ATTACHMENT: 'Archivo',
};

export interface BlockContent {
  text?: string;
  items?: string[];
  url?: string;
  label?: string;
  caption?: string;
  tone?: 'info' | 'success' | 'warning';
  /**
   * GALLERY blocks: consecutive blocks sharing this id are one gallery. Each
   * image keeps its own block — and its own pinned file version when published
   * (BR-132) — and the renderer lays the run out as a grid.
   */
  gallery?: string;
}

export interface ReportBlock {
  id: string;
  type: BlockType;
  content: BlockContent;
  attachment_id: string | null;
}

export interface WeekListItem {
  id: string;
  starts_on: DateOnly;
  ends_on: DateOnly;
  month_key: DateOnly;
  amount_due_minor: number;
  allocated_minor: number;
  outstanding_minor: number;
  status: PeriodStatus;
  is_published: boolean;
  has_unpublished_changes: boolean;
  report_id: string | null;
  comment_count: number;
}

/** A row of the card view: the list row plus a glimpse of its report. */
export interface WeekCardItem extends WeekListItem {
  report_title: string | null;
  /** The first line of text, at most 220 characters; null when there is none. */
  report_excerpt: string | null;
  report_images: number;
  /** What signed days not charged took off this installment (0059). */
  cancelled_minor: number;
  /** The payments behind it, net, with the day each arrived; empty in the list view. */
  payments: Array<{ amount_minor: number; paid_on: DateOnly }>;
}

export interface WeekPayment {
  id: string;
  kind: 'PAYMENT' | 'REFUND';
  amount_minor: number;
  allocated_minor: number;
  paid_at: string;
  method: string | null;
}

export interface PublicationInfo {
  version_id: string;
  version_number: number;
  status: 'PUBLISHED' | 'SUPERSEDED' | 'WITHDRAWN';
  published_at: string;
  withdrawn_at: string | null;
  withdraw_reason: string | null;
  published_by_name: string | null;
}

export interface WeekDetail extends WeekListItem {
  title: string | null;
  draft_version: number;
  /** Private to the OWNER; the CLIENT's projection never carries it (0037). */
  owner_notes: string | null;
  blocks: ReportBlock[];
  publication: PublicationInfo | null;
  publicationHistory: PublicationInfo[];
  publishedBlocks: ReportBlock[];
  payments: WeekPayment[];
}
