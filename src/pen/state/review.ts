import type { RewriteChange } from '@pen/api/rewrite';

export interface ReviewRow {
  key: string;
  paragraphs: number[];
  startParagraph: number;
  endParagraph: number;
  label: string;
  original: string;
  result: string;
  deleted: boolean;
  reason?: string;
  seg?: number;
  block?: number;
  isBlockSpan?: boolean;
}

function paragraphText(paragraphTexts: readonly string[], paragraph: number): string {
  return paragraphTexts[paragraph - 1] ?? '';
}

function paragraphRangeText(
  paragraphTexts: readonly string[],
  startParagraph: number,
  endParagraph: number,
): string {
  if (endParagraph <= startParagraph) {
    return paragraphText(paragraphTexts, startParagraph);
  }
  const slice: string[] = [];
  for (let p = startParagraph; p <= endParagraph; p += 1) {
    slice.push(paragraphText(paragraphTexts, p));
  }
  return slice.join('\n\n');
}

function rowLabel(startParagraph: number, endParagraph: number): string {
  return startParagraph === endParagraph
    ? `P${startParagraph}`
    : `P${startParagraph}-P${endParagraph}`;
}

export function buildReviewRows(
  changes: readonly RewriteChange[],
  paragraphTexts: readonly string[],
): ReviewRow[] {
  const rows: ReviewRow[] = [];

  for (const change of changes) {
    const startP = change.paragraph;
    const endP =
      typeof change.endParagraph === 'number' && change.endParagraph > startP
        ? change.endParagraph
        : startP;
    const isSpan = endP > startP;
    const deleted = change.replacement === '';
    const previous = rows.at(-1);

    if (
      !isSpan &&
      deleted &&
      previous?.deleted &&
      !previous.isBlockSpan &&
      startP === previous.endParagraph + 1
    ) {
      previous.paragraphs.push(startP);
      previous.endParagraph = startP;
      previous.key = `delete-${previous.startParagraph}-${previous.endParagraph}`;
      previous.label = rowLabel(previous.startParagraph, previous.endParagraph);
      previous.original = [
        previous.original,
        paragraphText(paragraphTexts, startP),
      ].join('\n');
      continue;
    }

    rows.push({
      key: deleted
        ? `delete-${startP}-${endP}`
        : isSpan
          ? `block-${startP}-${endP}`
          : `change-${startP}`,
      // 保持单决策锚点 [startP]，使整块采纳/丢弃与内联手改开箱即用
      paragraphs: [startP],
      startParagraph: startP,
      endParagraph: endP,
      label: rowLabel(startP, endP),
      original: paragraphRangeText(paragraphTexts, startP, endP),
      result: change.replacement,
      deleted,
      ...(change.reason ? { reason: change.reason } : {}),
      ...(change.seg !== undefined ? { seg: change.seg } : {}),
      ...(change.block !== undefined ? { block: change.block } : {}),
      ...(isSpan ? { isBlockSpan: true } : {}),
    });
  }

  return rows;
}
