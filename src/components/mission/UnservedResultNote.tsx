/**
 * DT-20261209-partial-delivery-r3: the lines of what a delivered request could not bring, on its row of the orders page (the same stored lines the result card and the e-mail say). It draws nothing for no line.
 */
export default function UnservedResultNote({ lines }: { lines: ReadonlyArray<string> }) {
  if (lines.length === 0) return null;
  return (
    <div className="rounded-[12px] border border-ln2 bg-sf2 px-3 py-2" role="note" data-testid="request-unserved">
      <ul className="m-0 list-disc pe-4 text-xs leading-[1.7] text-ink2">{lines.map((a) => <li key={a}>{a}</li>)}</ul>
    </div>
  );
}
