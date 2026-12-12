import { useEffect, useState } from "react";

export const soundLabels = { off: "关闭", rain: "雨声", waves: "海浪", noise: "白噪音" };
type Sound = keyof typeof soundLabels;
type Track = Exclude<Sound, "off">;
type AudioSession = {
  ctx: AudioContext;
  master: GainNode;
  limiter: DynamicsCompressorNode;
  noise: AudioBuffer | null;
  drops: AudioBuffer | null;
  voice: { kind: Track; retire: () => void } | null;
  revision: number;
};

const ambience = (() => {
  let active: AudioSession | null = null;
  let level = 0;
  const clamp = (n: number) => Number.isFinite(+n) ? Math.max(0, Math.min(1, +n)) : 0;
  const fade = (param: AudioParam, value: number, ctx: AudioContext, speed = 0.065) =>
    param.setTargetAtTime(value, ctx.currentTime, speed);

  function createSession(): AudioSession {
    const Audio = window.AudioContext;
    if (!Audio) throw new Error("当前浏览器不支持环境音");
    const ctx = new Audio();
    const master = ctx.createGain();
    master.gain.value = 0;
    const limiter = ctx.createDynamicsCompressor();
    limiter.threshold.value = -14;
    limiter.knee.value = 5;
    limiter.ratio.value = 12;
    limiter.attack.value = 0.004;
    limiter.release.value = 0.2;
    master.connect(limiter).connect(ctx.destination);
    return { ctx, master, limiter, voice: null, noise: null, drops: null, revision: 0 };
  }

  // Stereo textures are generated once per session, without network or audio files.
  function texture(ctx: AudioContext, drops: boolean) {
    const rate = ctx.sampleRate;
    const buffer = ctx.createBuffer(2, Math.ceil(rate * (drops ? 8.9 : 6.7)), rate);
    for (let channel = 0; channel < 2; channel++) {
      const samples = buffer.getChannelData(channel);
      if (!drops) {
        for (let i = 0; i < samples.length; i++) samples[i] = 2 * Math.random() - 1;
        continue;
      }
      for (let i = 0; i < 520; i++) {
        const start = Math.floor(Math.random() * samples.length);
        const freq = 650 + Math.random() * 2600;
        const length = Math.ceil(rate * (0.008 + Math.random() * 0.026));
        const strength = 0.035 + Math.random() ** 3 * 0.25;
        for (let t = 0; t < length; t++) {
          const fraction = t / length;
          const envelope = strength * (1 - fraction) ** 4;
          const tone = Math.sin(2 * Math.PI * freq * t / rate * (1 + 0.18 * fraction));
          samples[(start + t) % samples.length] += envelope * (tone + Math.random() - 0.5);
        }
      }
    }
    return buffer;
  }

  function makeVoice(session: AudioSession, kind: Track) {
    const { ctx, master } = session;
    const nodes: AudioNode[] = [], sources: AudioScheduledSourceNode[] = [];
    const keep = <T extends AudioNode>(node: T) => { nodes.push(node); return node; };
    const mix = keep(ctx.createGain());
    mix.gain.value = 0;
    mix.connect(master);
    function layer(buffer: AudioBuffer, highpass: number, lowpass: number, amplitude: number) {
      const source = keep(ctx.createBufferSource());
      source.buffer = buffer;
      source.loop = true;
      sources.push(source);
      const low = keep(ctx.createBiquadFilter());
      const high = keep(ctx.createBiquadFilter());
      high.type = "highpass";
      high.frequency.value = highpass;
      low.type = "lowpass";
      low.frequency.value = lowpass;
      high.Q.value = low.Q.value = -3;
      const gain = keep(ctx.createGain());
      gain.gain.value = amplitude;
      source.connect(high).connect(low).connect(gain).connect(mix);
      return { gain: gain.gain, cutoff: low.frequency };
    }
    function modulate(param: AudioParam, hz: number, depth: number) {
      const osc = keep(ctx.createOscillator());
      const scale = keep(ctx.createGain());
      osc.frequency.value = hz;
      scale.gain.value = depth;
      osc.connect(scale).connect(param);
      sources.push(osc);
    }

    session.noise ??= texture(ctx, false);
    if (kind === "rain") {
      const rain = layer(session.noise, 400, 5500, 0.65);
      modulate(rain.gain, 0.092, 0.08);
      modulate(rain.cutoff, 0.17, 600);
      session.drops ??= texture(ctx, true);
      layer(session.drops, 450, 5800, 0.72);
    } else if (kind === "waves") {
      const surf = layer(session.noise, 65, 1450, 0.85);
      modulate(surf.gain, 0.106, 0.49);
      modulate(surf.gain, 0.153, 0.18);
      modulate(surf.cutoff, 0.106, 820);
      modulate(surf.cutoff, 0.067, 260);
      layer(session.noise, 44, 340, 0.85);
    } else {
      layer(session.noise, 55, 9600, 0.49);
    }
    const at = ctx.currentTime;
    for (const source of sources) {
      if (source instanceof AudioBufferSourceNode && source.buffer) source.start(at, Math.random() * source.buffer.duration);
      else source.start(at);
    }
    fade(mix.gain, 1, ctx, 0.1);
    return {
      kind,
      retire() {
        fade(mix.gain, 0, ctx, 0.1);
        sources[0].onended = () => nodes.forEach(node => node.disconnect());
        for (const source of sources) source.stop(ctx.currentTime + 0.8);
      }
    };
  }

  function volume(value: number) {
    level = clamp(value);
    if (active) fade(active.master.gain, level * 0.28, active.ctx);
  }

  function stop() {
    const old = active;
    if (!old) return;
    active = null;
    const { ctx, master, limiter } = old;
    const release = () => {
      master.disconnect();
      limiter.disconnect();
      old.voice = old.noise = old.drops = null;
      if (ctx.state !== "closed") void ctx.close().catch(() => {});
    };
    if (ctx.state !== "running" || !old.voice) return release();
    fade(master.gain, 0, ctx, 0.035);
    window.setTimeout(release, 320);
  }

  async function play(kind: Track, value = level) {
    if (!["rain", "waves", "noise"].includes(kind)) throw new Error("不支持此环境音");
    const session = active ??= createSession();
    const revision = ++session.revision;
    volume(value);
    try {
      if (session.ctx.state !== "running") await session.ctx.resume();
      if (active !== session || revision !== session.revision) return;
      if (session.voice?.kind === kind) return;
      const next = makeVoice(session, kind);
      session.voice?.retire();
      session.voice = next;
    } catch (error) {
      if (active !== session || revision !== session.revision) return;
      stop();
      throw error;
    }
  }

  return { play, stop, volume };
})();

// Stay mounted in App so switching pages never restarts the sound.
export function useAmbience(running: boolean, sessionId?: number) {
  const [sound, setSound] = useState<Sound>("off");
  const [volume, setVolume] = useState(.35);
  const [error, setError] = useState("");
  useEffect(() => () => ambience.stop(), []);
  useEffect(() => {
    let current = true;
    if (running && sound !== "off") {
      void ambience.play(sound, volume).catch(reason => {
        if (current) {
          setError(String(reason));
          setSound("off");
        }
      });
    } else {
      ambience.stop();
    }
    return () => { current = false; };
  }, [sound, volume, running, sessionId]);
  return { sound, volume, error, setSound, setVolume, setError };
}
export type AmbientControl = ReturnType<typeof useAmbience>;
