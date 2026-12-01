"""配音：把每段旁白合成 mp3，同时拿到每个词的起止时间（用来让画面和字幕卡在词上）。

用法: tts.py <任务.json> <音色> <语速>
任务.json 是 [{"text": "...", "audio": "seg-0.mp3", "words": "seg-0.json"}, ...]
"""
import asyncio
import json
import sys

import edge_tts


async def speak(job, voice, rate):
    for attempt in range(1, 5):
        try:
            try:
                talk = edge_tts.Communicate(job["text"], voice, rate=rate, boundary="WordBoundary")
            except TypeError:  # 旧版本默认就是按词给时间
                talk = edge_tts.Communicate(job["text"], voice, rate=rate)
            words = []
            with open(job["audio"], "wb") as out:
                async for chunk in talk.stream():
                    if chunk["type"] == "audio":
                        out.write(chunk["data"])
                    elif chunk["type"] == "WordBoundary":
                        # 时间单位是 100 纳秒
                        words.append({"t": chunk["offset"] / 1e7, "d": chunk["duration"] / 1e7, "text": chunk["text"]})
            if not words:
                raise RuntimeError("没有拿到词的时间")
            with open(job["words"], "w", encoding="utf-8") as out:
                json.dump(words, out, ensure_ascii=False)
            return
        except Exception as err:  # 微软的在线服务偶尔连不上，重试几次
            if attempt == 4:
                raise RuntimeError(f"配音服务连不上，稍后再试: {err}") from err
            await asyncio.sleep(attempt * 2)


async def main():
    jobs_file, voice, rate = sys.argv[1:4]
    with open(jobs_file, encoding="utf-8") as f:
        jobs = json.load(f)
    await asyncio.gather(*(speak(job, voice, rate) for job in jobs))


asyncio.run(main())
