import { SpeakerSegment } from '../types';

export const MEETING_MINUTES_PROMPT =
  '请根据附带的多人对话转写内容整理结构化会议纪要，包含：1. 会议核心议题；2. 各参会人的主要观点与关切；3. 已确认结论、关键参数/条款及后续待办行动项（如内容涉及知识库政策、技术参数或方案报价，请检索当前知识库核对并标注引用角标）。';

export function formatMsTimestamp(ms: number): string {
  const totalSec = Math.max(0, Math.floor((ms || 0) / 1000));
  const mins = Math.floor(totalSec / 60);
  const secs = totalSec % 60;
  return `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
}

export function resolveSpeakerName(
  originalLabel: string,
  speakerNameMap?: Record<string, string>
): string {
  const custom = speakerNameMap?.[originalLabel]?.trim();
  return custom || originalLabel;
}

export function formatDiarizedTranscript(
  segments: SpeakerSegment[],
  speakerNameMap?: Record<string, string>
): string {
  return segments
    .map((seg) => {
      const label = resolveSpeakerName(seg.speaker_label, speakerNameMap);
      return `[${formatMsTimestamp(seg.begin_ms)} - ${formatMsTimestamp(seg.end_ms)}] ${label}：${seg.text}`;
    })
    .join('\n');
}

const LIGHT_SPEAKER_STYLES = [
  'bg-blue-500/15 text-blue-700 dark:text-blue-300 border-blue-500/30',
  'bg-emerald-500/15 text-emerald-700 dark:text-emerald-300 border-emerald-500/30',
  'bg-amber-500/15 text-amber-700 dark:text-amber-300 border-amber-500/30',
  'bg-purple-500/15 text-purple-700 dark:text-purple-300 border-purple-500/30',
  'bg-rose-500/15 text-rose-700 dark:text-rose-300 border-rose-500/30',
] as const;

const USER_BUBBLE_SPEAKER_STYLES = [
  'bg-white/20 text-white border-white/30',
  'bg-emerald-300/25 text-white border-emerald-200/35',
  'bg-amber-300/25 text-white border-amber-200/35',
  'bg-purple-300/25 text-white border-purple-200/35',
  'bg-rose-300/25 text-white border-rose-200/35',
] as const;

export function getSpeakerBadgeStyle(speakerId: number, onDarkUserBubble = false): string {
  const palette = onDarkUserBubble ? USER_BUBBLE_SPEAKER_STYLES : LIGHT_SPEAKER_STYLES;
  const idx = Math.abs(speakerId) % palette.length;
  return palette[idx];
}
