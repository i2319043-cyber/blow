let audioCtx: AudioContext | null = null;

function getCtx(): AudioContext | null {
  try {
    const Ctor =
      window.AudioContext ||
      (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!Ctor) return null;
    if (!audioCtx) audioCtx = new Ctor();
    if (audioCtx.state === 'suspended') {
      void audioCtx.resume();
    }
    return audioCtx;
  } catch {
    return null;
  }
}

export type SoundCue = 'open' | 'win' | 'loss' | 'chat';

export function playSound(cue: SoundCue, enabled: boolean): void {
  if (!enabled) return;
  const ctx = getCtx();
  if (!ctx) return;

  const now = ctx.currentTime;
  const playTone = (freq: number, start: number, dur: number, gainPeak: number, type: OscillatorType = 'sine') => {
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = type;
    osc.frequency.setValueAtTime(freq, start);
    gain.gain.setValueAtTime(0.0001, start);
    gain.gain.exponentialRampToValueAtTime(gainPeak, start + 0.012);
    gain.gain.exponentialRampToValueAtTime(0.0001, start + dur);
    osc.connect(gain);
    gain.connect(ctx.destination);
    osc.start(start);
    osc.stop(start + dur + 0.02);
  };

  if (cue === 'open') {
    playTone(540, now, 0.09, 0.06, 'triangle');
  } else if (cue === 'win') {
    playTone(587.33, now, 0.14, 0.07, 'sine');
    playTone(880, now + 0.09, 0.22, 0.08, 'sine');
  } else if (cue === 'loss') {
    playTone(320, now, 0.12, 0.055, 'triangle');
    playTone(240, now + 0.1, 0.18, 0.05, 'triangle');
  } else if (cue === 'chat') {
    playTone(720, now, 0.08, 0.05, 'sine');
  }
}
