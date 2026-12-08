// Formatting shared by the host window and the participant client.

/** Milliseconds as m:ss, or h:mm:ss past an hour. Never negative. */
export function formatDuration(ms) {
  const total = Math.max(0, Math.ceil(ms / 1000));

  const seconds = total % 60;
  const minutes = Math.floor(total / 60) % 60;
  const hours = Math.floor(total / 3600);

  const pad = (value) => String(value).padStart(2, '0');

  return hours > 0
    ? `${hours}:${pad(minutes)}:${pad(seconds)}`
    : `${minutes}:${pad(seconds)}`;
}

/** "1 card" / "3 cards", so call sites stop repeating the ternary. */
export function plural(count, singular, pluralForm = `${singular}s`) {
  return `${count} ${count === 1 ? singular : pluralForm}`;
}
