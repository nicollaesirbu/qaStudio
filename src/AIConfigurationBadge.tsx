export function AIConfigurationBadge({
  value,
}: {
  value?: { model: string; effort: string } | null;
}) {
  return value ? (
    <small className="aiConfigurationBadge">
      {value.model} · {value.effort} reasoning
    </small>
  ) : null;
}
