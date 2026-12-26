#!/usr/bin/env python3
"""Photoshoot Cinema: offline FFmpeg assembly from manifest.json and local files."""
from __future__ import annotations

import argparse
import json
import math
import os
import re
import shutil
import subprocess
import sys
import tempfile
from dataclasses import dataclass
from fractions import Fraction
from pathlib import Path

FPS = 30
FRAME = 1 / FPS
EPS = 0.002
FORMATS = {"16:9": (1920, 1080), "9:16": (1080, 1920)}
VIDEO_EXTS = {".mp4", ".webm", ".mov", ".m4v", ".mkv", ".ogv"}
AUDIO_EXTS = {".mp3", ".wav", ".m4a", ".aac", ".flac", ".ogg", ".opus", ".webm"}


class CinemaError(Exception):
    pass


def number(value, label, *, minimum=None, maximum=None):
    if isinstance(value, bool):
        raise CinemaError(f"{label}: требуется число")
    try:
        n = float(value)
    except (ValueError, TypeError):
        raise CinemaError(f"{label}: требуется число") from None
    if not math.isfinite(n) or (minimum is not None and n < minimum) or (maximum is not None and n > maximum):
        raise CinemaError(f"{label}: недопустимое значение")
    return n


def fmt(n):
    return f"{n:.6f}"


def run(cmd, *, capture=False, label="FFmpeg"):
    if capture:
        p = subprocess.run(cmd, stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True, encoding="utf-8", errors="replace")
        if p.returncode:
            raise CinemaError(f"{label}: код {p.returncode}\n{p.stderr[-4500:]}")
        return p
    p = subprocess.run(cmd)
    if p.returncode:
        raise CinemaError(f"{label}: код {p.returncode}")
    return p


def tool(name):
    exe = shutil.which(name)
    if not exe:
        # Windows: FFmpeg binaries can be placed beside this script, no PATH edit.
        here = Path(__file__).resolve().parent
        for parent in (here, here / "ffmpeg" / "bin"):
            candidate = parent / (name + (".exe" if os.name == "nt" else ""))
            if candidate.is_file():
                return str(candidate)
        raise CinemaError(f"Не найден {name}. Установите FFmpeg вместе с FFprobe или положите их рядом со скриптом.")
    return exe


def probe(ffprobe, path):
    return json.loads(run([ffprobe, "-v", "error", "-show_streams", "-show_format", "-of", "json", str(path)], capture=True, label=f"FFprobe: {path.name}").stdout)


def first_stream(info, kind):
    return next((s for s in info.get("streams", []) if s.get("codec_type") == kind and (kind != "video" or s.get("disposition", {}).get("attached_pic") != 1)), None)


def stream_duration(info, stream):
    for val in (stream.get("duration"), info.get("format", {}).get("duration")):
        try:
            d = float(val)
            if math.isfinite(d) and d > 0:
                return d
        except (ValueError, TypeError):
            pass
    raise CinemaError("FFprobe не смог определить длительность дорожки.")


def safe_name(name, extensions):
    if not isinstance(name, str) or not name or name in (".", "..") or any(c in name for c in "/\\:\x00"):
        raise CinemaError("Недопустимое имя файла в manifest.json.")
    if Path(name).suffix.lower() not in extensions:
        raise CinemaError(f"Неизвестный формат файла: {name}")
    return name


def inside(root, name):
    root = root.resolve()
    path = (root / name).resolve()
    if not path.is_relative_to(root):
        raise CinemaError(f"Путь за пределами рабочей папки: {name}")
    return path


@dataclass(frozen=True)
class Clip:
    index: int
    path: Path
    start: float
    end: float
    target: float
    frames: int
    actual: float
    video_stream: int
    audio_stream: int | None
    location: str
    transition: str


@dataclass(frozen=True)
class Plan:
    clips: list[Clip]
    duration: float
    frames: int
    width: int
    height: int
    manifest: dict
    warnings: list[str]


def validate_manifest(path, clips_dir, ffprobe):
    try:
        manifest = json.loads(path.read_text(encoding="utf-8-sig"))
    except (OSError, ValueError) as e:
        raise CinemaError(f"Не прочитан manifest.json: {e}") from None
    if not isinstance(manifest, dict):
        raise CinemaError("Манифест должен быть JSON-объектом.")
    aspect = manifest.get("aspectRatio", "16:9")
    if aspect not in FORMATS:
        raise CinemaError("Поддерживаются только 16:9 и 9:16.")
    rows = manifest.get("clips")
    if not isinstance(rows, list) or len(rows) != 6:
        raise CinemaError("В манифесте должно быть ровно 6 видео-слотов.")
    target_total = number(manifest.get("targetDurationSec"), "Длительность проекта", minimum=12, maximum=150)
    errors, warnings, clips = [], [], []
    seen = set()
    for i, row in enumerate(rows):
        prefix = f"Слот {i + 1}"
        try:
            if not isinstance(row, dict) or type(row.get("index")) is not int or row["index"] != i:
                raise CinemaError("индексы должны идти по порядку 0..5")
            if row.get("status") != "ready":
                raise CinemaError(f"статус {row.get('status')!r}, нужен ready")
            target = number(row.get("targetSec"), "targetSec", minimum=2, maximum=25)
            frames = round(target * FPS)
            if abs(frames / FPS - target) > EPS:
                raise CinemaError("targetSec не кратно кадру 30 FPS")
            start = number(row.get("trimStartSec"), "trimStartSec", minimum=0)
            end = number(row.get("trimEndSec"), "trimEndSec", minimum=0)
            if end - start <= 0.1:
                raise CinemaError("trimEndSec должен быть больше start минимум на 0.1 с")
            if abs((end - start) - target) > FRAME + EPS:
                drift = end - start - target
                raise CinemaError(f"отрезок {end - start:.3f}s вместо {target:.3f}s ({drift:+.3f}s). Исправьте таймлайн, trim или клип.")
            filename = row.get("fileName")
            if filename is None:
                filename = f"clip_{i:02d}.mp4"  # legacy manifest
            filename = safe_name(filename, VIDEO_EXTS)
            candidates = [inside(clips_dir, filename), inside(path.parent, filename)]
            source = next((p for p in candidates if p.is_file()), None)
            if source is None:
                raise CinemaError(f"файл {filename} не найден в clips/ и рядом с manifest.json")
            if source in seen:
                raise CinemaError("один файл указан в нескольких слотах")
            seen.add(source)
            info = probe(ffprobe, source)
            video = first_stream(info, "video")
            if not video or not video.get("width") or not video.get("height"):
                raise CinemaError("нет видеодорожки")
            actual = stream_duration(info, video)
            if start >= actual or end > actual + EPS:
                raise CinemaError(f"trim выходит за видео ({actual:.3f}s)")
            stated = row.get("actualSec")
            if stated is not None and abs(number(stated, "actualSec", minimum=0) - actual) > 0.2:
                warnings.append(f"{prefix}: браузер указал {stated}s, FFprobe измерил {actual:.3f}s; используется FFprobe.")
            if abs((end-start)-target) > EPS:
                warnings.append(f"{prefix}: расхождение {end-start-target:+.3f}s; максимум один кадр округления, без изменения скорости.")
            transition = row.get("transitionNext", "cut")
            if transition not in ("cut", "flash"):
                raise CinemaError("неизвестный переход")
            audio = first_stream(info, "audio")
            clips.append(Clip(i, source, start, end, target, frames, actual, int(video["index"]), int(audio["index"]) if audio else None, str(row.get("location") or "").strip(), transition))
        except (CinemaError, ValueError, KeyError) as e:
            errors.append(f"{prefix}: {e}")
    if errors:
        raise CinemaError("Рендер остановлен до запуска:\n- " + "\n- ".join(errors))
    frame_total = sum(c.frames for c in clips)
    if abs(frame_total / FPS - target_total) > EPS:
        raise CinemaError(f"Сумма сцен {frame_total/FPS:.3f}s не совпадает с проектом {target_total:.3f}s.")
    if abs(sum(c.end-c.start for c in clips) - target_total) > len(clips)*FRAME + EPS:
        raise CinemaError("Суммарный trim не совпадает с длительностью проекта.")
    for i in range(1, len(clips)):
        a, b = clips[i-1], clips[i]
        if a.transition == "flash" and (not a.location or not b.location or a.location.casefold() == b.location.casefold()):
            warnings.append(f"Стык {i} → {i+1}: flash отключён, смена локации не подтверждена.")
    width, height = FORMATS[aspect]
    return Plan(clips, frame_total/FPS, frame_total, width, height, manifest, warnings)


def video_filter(plan):
    parts = []
    for i, c in enumerate(plan.clips):
        vf = (f"[{i}:{c.video_stream}]trim=start={fmt(c.start)}:end={fmt(c.end)},setpts=PTS-STARTPTS,"
              f"scale={plan.width}:{plan.height}:force_original_aspect_ratio=decrease:force_divisible_by=2:flags=lanczos,"
              f"pad={plan.width}:{plan.height}:(ow-iw)/2:(oh-ih)/2,setsar=1,fps={FPS}:start_time=0:round=near,"
              f"format=yuv420p,tpad=stop_mode=clone:stop=1,trim=end_frame={c.frames},setpts=N/({FPS}*TB)")
        if i and plan.clips[i-1].transition == "flash" and plan.clips[i-1].location and c.location and plan.clips[i-1].location.casefold() != c.location.casefold():
            # Overlay three existing frames, never append time.
            for n, alpha in enumerate((0.72, 0.42, 0.18)):
                vf += f",drawbox=x=0:y=0:w=iw:h=ih:color=white@{alpha}:t=fill:enable='eq(n,{n})'"
        parts.append(vf + f"[v{i}]")
    parts.append("".join(f"[v{i}]" for i in range(6)) + "concat=n=6:v=1:a=0[vout]")
    return ";".join(parts)


def render_video(ffmpeg, plan, dst, crf, preset):
    cmd = [ffmpeg, "-hide_banner", "-nostdin", "-y", "-loglevel", "warning", "-stats", "-filter_complex_threads", "2"]
    for clip in plan.clips:
        cmd += ["-threads", "2", "-i", str(clip.path)]
    cmd += ["-filter_complex", video_filter(plan), "-map", "[vout]", "-an", "-c:v", "libx264",
            "-crf", str(crf), "-preset", preset, "-threads", "4", "-pix_fmt", "yuv420p",
            "-r", str(FPS), "-fps_mode", "cfr", "-movflags", "+faststart", str(dst)]
    run(cmd, label="Видео")


def audio_info(plan, ffprobe, music_arg, audio_mode, manifest_path):
    audio = plan.manifest.get("audio") or {}
    if not isinstance(audio, dict):
        raise CinemaError("audio в manifest должен быть объектом или null.")
    if audio_mode in ('keep', 'none'):
        return audio_mode, None
    music = None
    if music_arg is not None:
        music = music_arg.resolve()
        if not music.is_file():
            raise CinemaError(f"Не найден мастер-трек: {music}")
    elif audio.get("name"):
        music = inside(manifest_path.parent, safe_name(audio["name"], AUDIO_EXTS))
        if not music.is_file():
            raise CinemaError(f"В манифесте указан мастер-трек, но нет файла {music.name}")
    elif (manifest_path.parent / "music.mp3").is_file():
        music = (manifest_path.parent / "music.mp3").resolve()
    mode = ("replace" if music else "keep") if audio_mode == "auto" else audio_mode
    if mode in ("replace", "mix") and music is None:
        raise CinemaError("Для выбранного режима нужен мастер-трек.")
    master = None
    if music and mode in ("replace", "mix"):
        info = probe(ffprobe, music)
        stream = first_stream(info, "audio")
        if not stream:
            raise CinemaError("Мастер-трек не содержит аудио.")
        dur = stream_duration(info, stream)
        offset = number(audio.get("offsetSec", 0), "offsetSec", minimum=0)
        volume = number(audio.get("volume", 0.85), "volume", minimum=0, maximum=1)
        if offset >= dur:
            raise CinemaError("offsetSec выходит за пределы мастер-трека.")
        if dur-offset < plan.duration-FRAME:
            plan.warnings.append("Мастер-трек короче фильма: остаток будет тишиной, без зацикливания.")
        master = (music, int(stream["index"]), offset, volume)
    return mode, master


def render_audio_raw(ffmpeg, plan, mode, master, dst):
    keep = mode in ("keep", "mix") and any(c.audio_stream is not None for c in plan.clips)
    if not keep and master is None:
        return False
    cmd = [ffmpeg, "-hide_banner", "-nostdin", "-y", "-loglevel", "warning", "-filter_complex_threads", "2"]
    filters = []
    if keep:
        for i, c in enumerate(plan.clips):
            cmd += ["-i", str(c.path)]
            if c.audio_stream is None:
                chain = f"anullsrc=r=48000:cl=stereo,atrim=duration={fmt(c.target)},asetpts=PTS-STARTPTS"
            else:
                chain = (f"[{i}:{c.audio_stream}]atrim=start={fmt(c.start)}:end={fmt(c.end)},asetpts=PTS-STARTPTS,"
                         f"aresample=48000,aformat=sample_fmts=fltp:channel_layouts=stereo,apad,atrim=duration={fmt(c.target)},"
                         f"afade=t=in:st=0:d=0.01,afade=t=out:st={fmt(max(0,c.target-.01))}:d=0.01")
            filters.append(chain + f"[a{i}]")
        filters.append("".join(f"[a{i}]" for i in range(6)) + "concat=n=6:v=0:a=1[clipaudio]")
    if master is not None:
        mp, stream, offset, volume = master
        idx = 6 if keep else 0
        cmd += ["-i", str(mp)]
        filters.append(f"[{idx}:{stream}]atrim=start={fmt(offset)},asetpts=PTS-STARTPTS,aresample=48000,"
                       f"aformat=sample_fmts=fltp:channel_layouts=stereo,volume={fmt(volume)},apad,atrim=duration={fmt(plan.duration)},"
                       f"afade=t=in:st=0:d=0.25,afade=t=out:st={fmt(max(0,plan.duration-1.5))}:d=1.5[master]")
    output = "clipaudio" if keep else "master"
    if keep and master is not None:
        filters.append("[clipaudio][master]amix=inputs=2:duration=first:normalize=0[mixed]")
        output = "mixed"
    cmd += ["-filter_complex", ";".join(filters), "-map", f"[{output}]", "-c:a", "pcm_f32le", "-ar", "48000", "-ac", "2", str(dst)]
    run(cmd, label="Аудиослой")
    return True


def normalize_audio(ffmpeg, raw, dst, lufs, duration):
    loud = f"loudnorm=I={lufs}:TP=-1.5:LRA=11"
    p = run([ffmpeg, "-hide_banner", "-nostdin", "-i", str(raw), "-af", loud+":print_format=json", "-f", "null", "-"],
            capture=True, label="Измерение LUFS")
    measure = None
    for candidate in reversed(re.findall(r"\{[^{}]+\}", p.stderr)):
        try:
            data = json.loads(candidate)
            if "input_i" in data:
                measure = data
                break
        except ValueError:
            pass
    if measure is None:
        raise CinemaError("FFmpeg не вернул измерение LUFS.")
    names = {"input_i":"measured_I","input_tp":"measured_TP","input_lra":"measured_LRA","input_thresh":"measured_thresh","target_offset":"offset"}
    try:
        values = {out:float(measure[src]) for src,out in names.items()}
    except (KeyError, ValueError, TypeError):
        raise CinemaError("Некорректное измерение LUFS.") from None
    if all(math.isfinite(x) for x in values.values()):
        filter_ = loud + ":" + ":".join(f"{key}={value}" for key,value in values.items()) + ":linear=true"
    elif not math.isfinite(values["measured_I"]) and values["measured_I"] < 0:
        print("Аудиодорожка содержит тишину; нормализация пропущена.")
        filter_ = "anull"
    else:
        raise CinemaError("Невозможно нормализовать аудио: проверьте исходные дорожки.")
    filter_ += f",aresample=48000,apad,atrim=duration={fmt(duration)},asetpts=PTS-STARTPTS"
    run([ffmpeg, "-hide_banner", "-nostdin", "-y", "-loglevel", "warning", "-i", str(raw), "-af", filter_,
         "-c:a", "aac", "-b:a", "320k", "-ar", "48000", "-ac", "2", str(dst)], label="Нормализация и AAC")


def verify_output(ffprobe, path, plan, has_audio):
    info = probe(ffprobe, path)
    v = first_stream(info, "video")
    if not v or (v.get("width"),v.get("height")) != (plan.width,plan.height):
        raise CinemaError("Проверка результата: неправильное разрешение.")
    try:
        fps = Fraction(v.get("avg_frame_rate", "0/1"))
        frames = int(v.get("nb_frames", "0"))
    except (ValueError, TypeError, ZeroDivisionError):
        fps, frames = 0, 0
    if fps != FPS or frames != plan.frames or abs(stream_duration(info,v)-plan.duration) > FRAME:
        raise CinemaError(f"Проверка результата: ожидается {plan.frames} кадров, {plan.duration:.3f}s @30fps, получено {frames} кадров @ {fps}. Черновик не публикуется.")
    a = first_stream(info,"audio")
    if has_audio and (not a or abs(stream_duration(info,a)-plan.duration) > .06):
        raise CinemaError("Проверка результата: аудиодорожка имеет неверную длину.")


def main(argv=None):
    p = argparse.ArgumentParser(description="Склейка Photoshoot: локальный FFmpeg, 30 FPS, H.264 MP4.")
    p.add_argument("--manifest", type=Path, default=Path("manifest.json"))
    p.add_argument("--clips", type=Path, default=None, help="Папка clips; по умолчанию clips/ рядом с манифестом.")
    p.add_argument("--output", type=Path, default=None)
    p.add_argument("--music", type=Path, default=None, help="Ваш локальный мастер-трек (необязательно).")
    p.add_argument("--audio-mode", choices=["auto","keep","replace","mix","none"], default="auto")
    p.add_argument("--lufs", type=int, choices=[-14,-16], default=-14)
    p.add_argument("--crf", type=int, choices=range(14,22), default=17)
    p.add_argument("--preset", choices=["ultrafast","veryfast","fast","medium","slow","slower"], default="medium")
    p.add_argument("--check", action="store_true", help="Только проверка файлов и длительностей, без рендера.")
    p.add_argument("--overwrite", action="store_true", help="Явно разрешить заменить существующий итоговый файл.")
    args = p.parse_args(argv)
    try:
        ffprobe = tool("ffprobe")
        manifest = args.manifest.resolve()
        plan = validate_manifest(manifest, (args.clips or manifest.parent/"clips").resolve(), ffprobe)
        mode, master = audio_info(plan, ffprobe, args.music, args.audio_mode, manifest)
        for clip in plan.clips:
            print(f"Слот {clip.index+1}: {clip.path.name} | {clip.start:.3f}–{clip.end:.3f}s / {clip.target:.3f}s")
        for w in plan.warnings:
            print("ВНИМАНИЕ:", w)
        print(f"План: {plan.duration:.3f}s, {plan.frames} кадров, {plan.width}x{plan.height}, звук: {mode}.", flush=True)
        if args.check:
            print("ПРОВЕРКА ПРОЙДЕНА. Рендер не запускался.")
            return 0
        ffmpeg = tool("ffmpeg")
        duration_label = str(int(plan.duration)) if plan.duration.is_integer() else str(round(plan.duration,3)).replace(".","_")
        out = (args.output or manifest.parent / f"final_{duration_label}s.mp4").resolve()
        protected = {manifest, *(c.path for c in plan.clips)}
        if master:
            protected.add(master[0])
        if out in protected or out.suffix.lower()!=".mp4":
            raise CinemaError("Итог должен быть отдельным файлом MP4.")
        if out.exists() and not args.overwrite:
            raise CinemaError(f"Файл {out.name} уже существует. Выберите новое имя или явно используйте --overwrite.")
        out.parent.mkdir(parents=True,exist_ok=True)
        with tempfile.TemporaryDirectory(prefix="_cinema_tmp_", dir=out.parent) as tmp:
            work=Path(tmp); video=work/"video.mp4"; raw=work/"mix.wav"; audio=work/"audio.m4a"; final=work/"final.mp4"
            print("Рендер видео (одна перекодировка, без добавления кадров flash)…",flush=True)
            render_video(ffmpeg,plan,video,args.crf,args.preset)
            verify_output(ffprobe,video,plan,False)
            has_audio=mode!="none" and render_audio_raw(ffmpeg,plan,mode,master,raw)
            if has_audio:
                normalize_audio(ffmpeg,raw,audio,args.lufs,plan.duration)
                run([ffmpeg,"-hide_banner","-nostdin","-y","-loglevel","warning","-i",str(video),"-i",str(audio),
                     "-map","0:v:0","-map","1:a:0","-c","copy","-movflags","+faststart",str(final)],label="MP4")
            else:
                video.replace(final)
                print("Мастер-трек и исходный звук отсутствуют либо отключены; результат без звука.")
            verify_output(ffprobe,final,plan,has_audio)
            if out.exists() and not args.overwrite:
                raise CinemaError("Итоговый файл появился во время рендера; существующий файл не заменён.")
            os.replace(final,out)
        print(f"ГОТОВО: {out} | {plan.duration:.3f}s / {plan.frames} кадров",flush=True)
        return 0
    except (CinemaError,OSError,json.JSONDecodeError) as e:
        print(f"ОШИБКА: {e}",file=sys.stderr,flush=True)
        return 1


if __name__ == "__main__":
    raise SystemExit(main())
