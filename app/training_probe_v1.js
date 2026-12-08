"use strict";

/*
 * CHUNITHM Mate - unified scene pause probe v39 (chart seek + audio seek).
 *
 * v43 (2026-12-07): training run lifecycle.
 *
 *   - v43.3: the panel's "第 x 首" follows the in-match track (1..3) from
 *     the settle argument instead of the cumulative run counter, and the
 *     pre-settle music-detail entry is restored just before the settle's
 *     rating rebuild so a training chart cannot raise the displayed rating.
 *   - The game's "2" restart no longer counts as a new track.  A completed
 *     track always calls the settle function once; a restarted attempt
 *     never does.  A run that ended without a settle and is followed by a
 *     run on the same scene object within 15 s is the same track restarted:
 *     runIndex stays, attempt increments, the score-void latch survives and
 *     the panel is shown again.
 *   - Training rate is per-track.  A run end always hands the game back at
 *     1.00x (restoreRateOnThread forces targetRate to 1.00 with
 *     rateDirty=false), but the rate the track had is remembered: a restart
 *     of the same track re-applies it, only a real track change drops it.
 *     F11 and the panel's "恢复 1.00×" button are the immediate manual
 *     override.
 *
 * While paused, F1 moves the chart clock 2 s back and F2 moves it 2 s
 * forward. v37 proved the chart half of that: the Stopwatch base at +0x0c
 * is a START TIMESTAMP, so the resume write is `baseDelta = -chartDelta`
 * and the chart lands 2 s away in one step without a chart restart.
 *
 * v38 adds the audio half, only on a resume that carries a seek:
 *
 *   1. FUN_01331e7e(music, 0x3c)   locked public stop; walks the voice
 *      list and releases every voice back to the pool.
 *   2. FUN_013314bc(music, ms, 0)  stores the new start time in
 *      musicObject+0x98 and in the CRI parameter table (id 0x76).
 *   3. FUN_013317ff(music)         creates one player/voice; because
 *      musicObject+0xa5 is still 1 (paused), the voice is created in the
 *      paused state and does not sound yet.
 *   4. FUN_01331f0e(music)         re-applies the parameter table (id 3
 *      pitch included) to the new voice.
 *   5. the existing FUN_0132f5a1(music, 0) resume then clears +0xa5 and
 *      starts that voice.
 *
 * The official FUN_0125fe30 play path is deliberately avoided: it clears
 * the parameter override table, which would drop the pitch write.
 *
 * The target is the chart position of the last applied seek
 * (`chart_target_s * 1000`). The exact chart-to-audio origin is calibrated
 * from the log; v39 records the pre/post voice count, paused byte, seek
 * u64, new voice pointer and its inner player so a wrong offset is visible
 * without guessing.
 *
 * v39 (2026-12-05) keeps the same write chain and only changes measurement:
 *
 *   - v38 judged success with `return value == 0`, but FUN_013317ff is a
 *     void function and that EAX was just the new handle id, so every good
 *     seek was logged as `audio_seek_failed`. v39 judges success from state
 *     (voices > 0 and still paused right after the voice start) and logs the
 *     raw return separately as `voice_ret_untrusted`.
 *   - both pause and seek snapshots now include music+0x8c/+0x90/+0x94 and
 *     the fresh voice's +0x4c/+0x50/+0x54/+0x58, plus the +0x98/+0x9c u64,
 *     so the FUN_01333139 branch (`type < 4` => direct +0x98 start time,
 *     `type >= 4` => FUN_013341f7 with +0x90/+0x94) is visible at runtime.
 *     v38 only ever wrote +0x98, so if the source type is >= 4 the write
 *     could not have moved playback at all - which is what the last test
 *     sounded like.
 *
 * v37 direction note (still valid): `elapsed = accumulated + (now - base)`,
 * so base +2000 ms means 2 s less chart time. The queue is kept in CHART
 * milliseconds (+ = forward).
 *
 * Everything else - rate, pitch, note flow, pause, logging, F6 dump - is
 * unchanged from v37.
 *
 * v35 history (note layout correction).
 *
 * v35 changes no game write and changes no runtime behaviour: pause, rate,
 * pitch, note-speed and logging are byte-for-byte v34. It only rewrites the
 * F6 diagnostic, because v34's runtime dump disproved the old note layout.
 *
 * What v34 proved (pause_probe_v34.log, 4 snapshots at scene clock
 * 362.39 / 489.40 / 561.34 / 710.57):
 *   - notes_manager=0xf157e18, same_as_gate=false: the pool owner is right.
 *   - pool is stable at count=11 capacity=13 begin=0x8ae0d5a8.
 *   - 11 elements carry 8 distinct vtables, so they are per-class note
 *     groups, not the individual notes of the chart.
 *   - the old row fields were wrong: byte at +0x3A read 0x53/0x23/0x4E/...
 *     and never 0..7, and +0x48/+0x49 produced pointer-sized floats.
 *
 * The reason: FUN_00c444b0 is `void __fastcall f(int *param_1)` and reads
 * param_1[0x24], param_1[0x3A], param_1[0x48], param_1[0x49]. Those are
 * int-index expressions, i.e. byte offsets +0x90, +0xE8, +0x120, +0x124.
 * The old probe used the indices as byte offsets, so it sampled unrelated
 * words. v35 uses the corrected offsets and additionally scans each of the
 * 11 group objects for inner begin/end/capacity triples, which is where the
 * real per-note arrays live (v34's raw dump already shows three of them at
 * +0x34, +0x58 and +0x68).
 *
 * v35 also records scene+0x300 in 60 Hz units next to the stopwatch (v34
 * showed 362.39 at stopwatch 6240 ms, i.e. the clock is ~60 Hz frames, not
 * seconds and not milliseconds), and probes the music item that the official
 * seek chain works on (item = musicObject - 0xC, fields +0x54/+0x58/+0x5C
 * and the target time at +0xA8).
 *
 * v34 history (note-pool owner fix):
 *
 * v34 changes no game write and changes no runtime behaviour: the pause,
 * rate and note-speed chains are byte-for-byte v33. It only fixes the F6
 * diagnostic so it reads the note pool from the real owner and gathers the
 * clock/seek fields the forward/backward work needs.
 *
 * Why: v33 (and every probe since the pool dump was added) called
 * dumpNotePool(<scene gate object>). The pool vector lives in the
 * projView::NotesManager singleton at *(0x01cb96cc) - the same object that
 * owns scene clock +0x300 and note speed +0x354 - while the gate object is
 * a different allocation. v33's own code already resolves the singleton in
 * resolveNoteScene() for the note-speed compensation, but the dump path
 * never used it, which is why the F6 log could report
 * vector_header_implausible. v34 reads the pool through resolveNoteScene()
 * and logs gate_object / notes_manager / same_as_gate side by side so the
 * ownership question is answered by the log itself.
 *
 * v34 also emits note_pool_time next to the dump: scene+0x300, gate+0x13c,
 * musicObject+0x98 (seek, ms), the playing sound node's FUN_0132c894
 * snapshot with its 64-bit position (microseconds) and the stopwatch
 * elapsed value. That is the raw evidence needed to align chart time with
 * audio position before any seek prototype is attempted.
 *
 * History: v33 removes the last periodic stutter measured in v32
 *
 * v33 changes no game write. It removes the last periodic stutter measured
 * in v32: pause_probe_v32.log has 24 frame_gap events, and every gap during
 * normal play (no hotkey) sits 39-51 ms after an audio_rate_sample, at an
 * exact 15 s cadence, 42-61 ms each. All 18 samples logged
 * lookup_failed=1 reason=no_playing_node, so the sampler had never produced
 * a usable snapshot since v22 while still walking the sound tree
 * synchronously on the game thread. v33 turns it off during normal play
 * (rate_applied already logs the full pitch chain on every F9/F10). The
 * frame_gap watchdog stays so the next session can prove the cadence is
 * gone; the only remaining gaps should be run start and explicit key
 * presses.
 *
 * v32 changes no game write. It targets the random stutter the user saw
 *
 * v32 changes no game write. It targets the random stutter the user saw
 * while playing with no hotkey pressed. Candidate cause in v31 was probe
 * overhead on the game thread: every appendLog opened the log file, wrote,
 * called File.flush() (an fsync) and closed it, and also pushed the full
 * detail string through Frida console.log to the host console. Rate-change
 * windows in pause_probe_v31.log show the dose response:
 *
 *   5-10 log lines / 5 s window -> avg 99.4 fps (min 89.4)
 *   11-30 log lines             -> avg 87.0 fps (min 75.6)
 *   31+  log lines              -> avg 18.6 fps
 *
 * v32 therefore buffers log lines in memory and writes them through one
 * long-lived File handle at most twice a second, with fsync only on rare
 * urgent events, and only mirrors a short whitelist of events to the
 * console. It also adds a per-frame gap watchdog (frame_gap) that records
 * every gap >= 40 ms with how long ago the previous log flush and audio
 * sample were, so the next session can prove or drop the logging
 * hypothesis instead of guessing. Low-value periodic probes are removed
 * or slowed: the 2 s audio_phase_sample control group is gone (it never
 * produced a sample since v22), audio_rate_sample drops to 15 s, the
 * per-frame clock trace is off, and the heartbeat no longer walks the
 * note pool or the sound tree.
 *
 * v31 keeps the verified v29 rate chain (ViewTiming scale, CRI cent pitch,
 * commit) and the v30 idea - write visual note speed = original / rate so
 * the chart crosses the screen at the player's own setting - but fixes the
 * owner object. v30 wrote scene+0x354 on the object the scene gate receives
 * in ECX; v30's own log proved that field holds a heap pointer there
 * (note_speed_original=9.076077081676907e+29 on gate 0x717f5458), and the
 * static audit showed the real store targets *(0x01cb96cc) instead.
 *
 * Static evidence (tools/rea-analysis/ghidra-persistent/note-speed-*.log):
 *
 *   FUN_00dd1500 (scene setup)
 *     00dd158a  MOV EAX,[0x01cb96cc]        note-speed owner singleton
 *     00dd158f  MOV [EBP-0x1f8],EAX
 *     00dd1821  MOV ESI,[EBP-0x1f8]         ESI = owner
 *     00dd1881  LEA ECX,[EDI+0x19c]         player setting source
 *     00dd188e  CALL 0x004195dd             read player note speed
 *     00dd1893  FSTP float [EBP-0x1f8]
 *     00dd1899  MOVSS XMM0,[EBP-0x1f8]
 *     00dd18a1  MAXSS XMM0,[0x018a2720]     lower bound
 *     00dd18aa  MOV ECX,ESI
 *     00dd18b1  CALL 0x0043d9e2             FUN_00b44120: store +0x354
 *
 *   FUN_00b44120
 *     *(float *)(ECX + 0x354) = XMM0        pure store, no side effects
 *
 *   FUN_00b414f0 / FUN_00b41340 (note placement)
 *     D = K - owner[0x358] * (owner[0x3a8] + t) * owner[0x354] * localWarp
 *
 * On-screen flow is therefore proportional to rate * noteSpeed * localWarp.
 * v31 writes noteSpeed = original / rate on *(0x01cb96cc), which keeps the
 * flow constant in real time while the chart clock, music pitch and
 * judgment all still run at the training rate; the chart's own localWarp
 * (speed-up/slow-down gimmicks) is untouched. The original value is
 * relearned per owner object and written back on run end and session stop.
 * A run-end restore that cannot write is remembered, so the next rate
 * change recovers the true base instead of compounding it. If the note
 * speed cannot be read the rate change still applies and the failure is
 * logged.
 *
 * v29 removes the v28 F12 pitch-unlock experiment entirely. v28 proved that
 * writing 1200*log2(rate) into CRI parameter id 3 and running the commit
 * pass is enough to make the music follow the rate, with no F12 at all
 * (user test: F9 from 1.00 down to 0.65, every step audible). F12, however,
 * wrote two values that were never proven safe:
 *
 *   - DAT_01cea25c (master pitch) was forced to max(1.0, rate), which
 *     lowered a live 4.0 to 1.0;
 *   - voice+0x1e4 was overwritten with 1, but at runtime that dword holds a
 *     heap pointer (0x2B023568 in the v28 session), not a boolean.
 *
 * 6.4 s after the F12 press the game started failing every scene update
 * with "access violation accessing 0x5" (1 + 4), and the process died.
 * v29 therefore keeps only the verified cents write + commit chain and
 * turns F12 into a log-only no-op. No master or voice field is ever
 * written by this build.
 *
 * v28 fixes the unit of CRI parameter id 3. Static audit after v27 showed
 * that the slot (*(player+0x10c) + 4) is read by FUN_013464e5 as
 *
 *     ratio = pow(2.0, slotValue * (1.0f / 1200.0f))
 *
 * i.e. the slot holds PITCH IN CENTS, 1200 cents per octave. v26 and v27
 * wrote 0.10 .. 2.00 into it, which is 0.10 .. 2.00 CENTS: at most a
 * 0.12 % speed change. That is exactly the "speed and volume both
 * unchanged" result the user reported for v27, so the write path was fine
 * and only the unit was wrong.
 *
 * v28 therefore writes 1200 * log2(rate) (0.5x -> -1200, 0.25x -> -2400,
 * 2.0x -> +1200) and records the unit conversion in the log.
 *
 * The same audit found the final pitch is filtered twice before it reaches
 * the DSP (FUN_0134c7f5 and FUN_0134d084 both read voice+0x1e4 and
 * DAT_01cea25c):
 *
 *   if (*(int*)(voice + 0x1e4) != 1)                 -> pitch = 1.0
 *   else if (DAT_01cea25c <= pitch)                  -> pitch = 1.0
 *
 * DAT_01cea25c is the global "master pitch" set by FUN_0134bbb6(cents) as
 * pow(2, cents/1200); its static initial value is 0.0f. v28 reads both
 * inputs (plus the per-voice +0x1e8/+0x1e9/+0x1ec/+0x1fa/+0x1fb bytes and
 * the +0x3c pitch descriptor) at every rate change and every 2.5 s sample.
 *
 * v28 runtime data later showed that model of the clamp is wrong:
 * engine_master was a steady 4.0, and engine_predicted still read 1.0 in
 * samples where the music was already audibly resampled. Those fields stay
 * as observation only (engine_model marks the prediction untrusted); no
 * decision is based on them any more.
 *
 * v27 is v26 plus one commit call. v26 proved that writing CRI parameter
 * id 3 succeeds (53/53 rate changes, music_pitch_after matched the target)
 * but leaves the audible stream untouched at every rate, and that only the
 * pre-v25 builds plus v26 changed loudness. Up to v25 nothing wrote a sound
 * parameter at all, so the id 3 write itself is the only v26 addition on
 * that path.
 *
 * The table edit alone is not visible to a running voice: voices read their
 * parameters from their own inner player, which the game fills from the
 * table in FUN_01331f0e(player) (walk player+0xa8, call FUN_013505ac per
 * voice). v27 calls that function once per rate change, right after the
 * id 3 write, and logs the voice list before and after.
 *
 * v26 is v25 plus the first real playback-speed write: CRI parameter id 3.
 *
 * Static proof gathered after v25 was written (read-only Ghidra):
 *   FUN_01330f4c(player, pitch)  = criAtomExPlayer_SetPitch
 *       -> FUN_0137838e(*(player + 0xb4), 3, pitch)
 *   FUN_01331730(player, value)  = criAtomExPlayer_SetVolume
 *       -> FUN_0137838e(*(player + 0xb4), 0, value)
 *   FUN_013783cc(block, id, v)   = parameter table insert/replace
 *       entries are {u16 id, u32 float value}, count at block + 0x2a4
 *   SetPitch has zero callers in the game, so nothing else fights the
 *   trainer for id 3. SetVolume is what the game's own update loop calls
 *   with manager+0x1f4, which is why every "+0x1f4 rate" experiment only
 *   ever changed loudness: it is the music volume, not a rate.
 *   SetPitch refuses to run when player+0xa7 ("audio synced time
 *   calculation") is set, so v26 calls the parameter-table setter directly
 *   and logs that flag instead of clearing it.
 *
 * v26 therefore writes exactly two things per rate change:
 *   - ViewTimingManager (chart clock), unchanged from v25;
 *   - parameter id 3 on the music player's table (audio playback speed).
 * Volume (id 0) and manager+0x1f4 stay untouched.
 *
 * v24 hardware results:
 *   - the game returned to about 100 fps, so removing the four hot-path
 *     Interceptor hooks fixed the v23 frame-rate collapse;
 *   - the chart rate works and F8 pause/resume still works;
 *   - manager+0x1f4 read back exactly the requested rate (0.80, 1.25),
 *     and the game copied it into music parameter id 0;
 *   - however, the music speed did not change. Lower rates made the music
 *     quieter and higher rates made it louder, while the playback speed
 *     stayed the same. v23 showed the same loudness coupling.
 *
 * The +0x1f4 path is therefore a gain/volume input, not a playback-speed
 * input for an already-running stream. v25 stops writing it completely.
 * It also stops writing manager+0x1ef and node+0x68. The only game state
 * this build changes for speed is ViewTimingManager, which drives the
 * chart clock. The sound manager, music parameter id 0 and sound tree are
 * read only when the user changes rate or a run ends, and the log marks
 * every such line with music_write=disabled.
 *
 * This round deliberately does not attempt music-rate synchronisation.
 * Its acceptance criterion is that the chart still scales while music
 * loudness no longer follows the rate.
 *
 * v24 history below.
 *
 * v24 (performance build).
 *
 * v24 fixes the v23 frame-rate collapse. In pause_probe_v23.log the game
 * held frame_calls at +6..8 per second, while pause_probe_v22b.log held
 * +100 per second with the same scene gate. The cost was not the periodic
 * audio sampling: four Interceptor hooks (FUN_01331730, FUN_013783cc,
 * FUN_01331f0e and FUN_0132c894) sit on functions the sound manager calls
 * ~130-150 times per second, and every one of them paid a Frida callback.
 * v24 removes all four. The same facts are read directly from the music
 * player's parameter table with a few plain memory reads at key-press
 * time only, and the sampling intervals are raised to 2.5 s / 2 s.
 *
 * v23 history below.
 *
 * v23 (diagnostic build).
 *
 * v23 keeps the pause / resume / sync algorithm of v21/v22 unchanged and
 * replaces the failed millisecond probe with the real playback tree:
 *   - the music handle now comes from sound node +0x28, the exact field the
 *     game passes to FUN_0132c894, instead of musicObject+0xbc;
 *   - every second the scene gate samples each playing node's player
 *     snapshot and compares its position delta against the scene clock, so
 *     "the chart scales but the music does not" becomes a logged number;
 *   - read-only hooks on FUN_01331730 -> FUN_013783cc -> FUN_01331f0e show
 *     whether a rate command reaches parameter id 0 of the playback table
 *     and is committed.
 * Each sample also tags the node that matches the scene's music object
 * (+0xb4 playback block / +0xbc handle), so the music node can be told
 * apart from sound effects.
 *
 * v22 history (kept for reference): MS-TIME DIAGNOSTICS ONLY, pause /
 * resume / sync algorithm unchanged from v21.
 *
 * Static facts verified read-only in Ghidra:
 *   - 0x013eab40 is slot +0x24 of the CriManaSoundAtomEx vtable
 *     (vtable 0x019d8680, slot address 0x019d86a4). It is
 *     __thiscall(this, u64* outMs, u64* outScale): it reads the playback
 *     handle at this+0x154 and returns outMs = FUN_0132ce48(handle),
 *     outScale = 1000. A handle of -1 yields outMs = 0.
 *   - 0x0132ce48(handle) is __cdecl: it calls FUN_0132cf00(handle) (the
 *     64-bit microsecond counter) and divides by 1000, returning u32 ms
 *     (0 when the counter is <= 0).
 *   - 0x01332214 (the innermost counter) is never entered by the game in
 *     v21's log, so it is not on the active playback path.
 *
 * v22 records, per pause:
 *   - the game's own ms-wrapper hits (handle + returned ms),
 *   - the game's own GetTime hits (this, this+0x154, outMs),
 *   - a direct read-only ms probe FUN_0132ce48(music_object+0xbc) before
 *     the pause call and at the settled anchor.
 * No game state is written for these diagnostics.
 *
 * v22 also samples the direct probe once per second while a run is active,
 * always on the game thread from the scene gate, so "keeps increasing during
 * play" can be proven even if the game never calls the getter itself.
 *
 * Diagnostic isolation: FUN_0132ce48 goes through FUN_0132cf00, which may
 * populate the FUN_01332214 cache the v21 raw path reads. This build pins
 * that raw path off (AUDIO_RAW_PATH_ENABLED = false), so the pause/resume
 * and resume-sync behaviour stays exactly as inert as it was in v21 and the
 * ms values remain log-only.
 *
 * Pause core verified on hardware in v11 and kept unchanged:
 *   - replace the shared scene thunk 0x00443135 (stored at scene object
 *     +0xbc, jumps to FUN_00dd42d0) so pause/resume runs on the game thread
 *     at a frame boundary;
 *   - while paused skip the gated tick and also return early from direct
 *     FUN_00dd42d0 calls for the paused object (the 21-entry dispatcher at
 *     0x00dd6920 bypasses the thunk);
 *   - pause/resume ADX2 music through FUN_0132f5a1;
 *   - on resume advance the timeline Stopwatch base (+0x0c) by the pause
 *     duration read from the Stopwatch itself.
 *
 * v12 removed the 15 s auto-resume and the +0x580 chart rebase. In-game
 * observation showed +0x4c stays 0 for the whole song and +0x580 is only
 * maintained by the fixed-step path the game does not use, so the rebase
 * never applied and must not be written. Run detection uses +0x13c only.
 *
 * Music field names used below (from the persistent Ghidra audit):
 *   +0x98  seek / playback start (64-bit time, lo/hi)
 *   +0xa5  pause state byte
 *   +0xa8  sound node list head
 *   +0xb4  playback block / handle pointer
 *   +0xbc  playback handle id
 *
 * v13 is still read-only:
 *   - stop reading the scene Stopwatch once the run has ended. The v12 log
 *     recorded 614 access violations after the chart scene was torn down:
 *     the scene address stayed mapped but its Stopwatch pointer was stale.
 *   - resolve the ADX2 sound manager behind DAT_01CA0E58 and log its vtable,
 *     rate (+0x1f4), refresh flag (+0x1ef), alternate flag (+0x1f0), chain
 *     head (+0x1e4) and the first entry's playback object (+0x0c), rate
 *     scale (+0x4c, EBX = entry+0x18) and force flag (+0x50).
 *
 * Playback rate, seek, forward and rewind are not implemented yet. The
 * instance and the time units must be confirmed on hardware first.
 *
 * v14 keeps v13 read-only and fixes the sound instance chain:
 *   - DAT_01CA0E58 is only a legacy comparison. The real Adx2Driver hangs
 *     off sound::SoundManager at +4 (owner = *(0x01CB7378)); FUN_01257940
 *     frees and rebuilds that driver, while the SoundManager singleton
 *     itself is built once by FUN_00A99890. The driver pointer is therefore
 *     re-read on every sample, accepted only with vtable 0x019A5D78, and
 *     pointer switches are counted.
 *
 * v15b adds the training playback rate (0.1 .. 2.0, step 0.05):
 *   - the multiplier is the engine's own ViewTimingManager fields. The
 *     content clock FUN_00DD7720 (verified by disassembly at 0x00DD7A03)
 *     does
 *       scale = 1.0
 *       if (manager+4 != 0) scale = manager[+0x10] * manager[+0x0C]
 *       t144 += (t13c - t140) * scale
 *     so writing +4 = 1, +0x0C = rate, +0x10 = 1.0 scales the chart clock
 *     without touching the real-time fields t134/t13c.
 *   - DAT_01CB9F50 is a pointer global (MOV EDI,[0x01CB9F50]); the manager
 *     instance is re-read on every apply because NotesManager rebuilds it.
 *   - the music side writes SoundManager driver +0x1F4 = rate and then
 *     +0x1EF = 1, the same refresh the game performs at 0x01261672.
 *   - +0x0B must stay 0: +4 != 0 together with +0x0B != 0 selects the
 *     fixed-step branch at 0x00DD77F0, which would fight the scale.
 *   - the original +4/+0x0C/+0x10 are saved per instance and restored when
 *     the rate goes back to 1.0 and when the run ends.
 *
 * Hotkeys: F6 note pool dump, F7 session on/off, F8 pause/resume, F9 rate -0.05,
 * F10 rate +0.05, F11 rate = 1.00, F12 disabled (log only, no memory write).
 * Holding F9/F10 repeats after 350 ms.
 *
 * v16 is read-only on top of v15b. It adds the note-pool observation that the
 * forward/rewind design depends on:
 *   - NotesManager::reset (FUN_00b43a60) walks the note object pointer array
 *     stored at +0x2DC .. +0x2E0 with 4-byte elements and frees each note via
 *     its vtable slot +8, so +0x2DC/+0x2E0/+0x2E4 are begin/end/capacity.
 *   - each note keeps its chart start at +0x24, its state byte at +0x3A and
 *     the two expire thresholds at +0x48/+0x49 (FUN_00C444B0:
 *     state 0 -> 2 when scene[+0x300] - note[+0x24] >= note[+0x48]).
 *   - every heartbeat records count/capacity, the state histogram, the number
 *     of notes still in state 0 whose start already passed the scene clock and
 *     the next pending start.
 *   - F6 writes a full dump: header, vtable histogram, the first 20 and last 5
 *     rows, and a raw dword window of the first three notes so the struct
 *     layout can be confirmed against real charts (Tap/Hold/Slide/Mine).
 * Nothing here writes game memory.
 *
 * v17 fixes the per-pause drift measured in v16.
 *
 * Symptom: every pause/resume pair left the chart slightly behind the music,
 * and the offset accumulated (13..15 ms per pause over five pauses).
 *
 * Cause: the Stopwatch runs on the engine's wall clock even while the scene
 * update is skipped, so the elapsed value sampled right after
 * FUN_0132f5a1(1) is that much earlier than the point the ADX2 stream
 * actually stopped at. v16 stored that first sample as the pause anchor and
 * later subtracted it from the resume-time elapsed, so the resume elapsed
 * landed 13..15 ms short of the audio stop point on every pause.
 *
 * v16 hardware pairs (first sample -> value 13..15 ms later in the same
 * gate callback): 2429/2443, 17467/17481, 28839/28854, 32090/32103,
 * 32581/32595. The reader itself is cheap, the clock simply keeps running
 * across the pause call, and the audio stream keeps playing for that same
 * span before ADX2 applies the pause. That span is the pause anchor error.
 *
 * v17 therefore:
 *   - waits PAUSE_ANCHOR_SETTLE_MS (14 ms, the measured audio-pause latency)
 *     after the first sample, then uses the settled reading as the pause
 *     anchor; PAUSE_ANCHOR_EXTRA_MS stays 0 as a fine trim on top;
 *   - keeps the first value only for logs, and also records an independent
 *     "first gated frame of the pause" anchor so the next run can compare
 *     both candidates without changing behaviour;
 *   - logs the old (v16) delta as a shadow value and the elapsed error left
 *     right after the base write;
 *   - traces twenty forwarded frames after each resume (t134, t13c, t140,
 *     t144, scene+0x300, raw stopwatch fields) so chart catch-up after the
 *     compensation is visible in the log.
 *
 * v18 keeps every v17 pause/resume decision (including the 14 ms settle wait
 * as a comparison sample) but stops guessing the anchor: it measures the
 * real ADX2 playback position and derives the anchor from it.
 *
 *   anchor = elapsed_at_audio_sample_before_pause_call
 *          + (final_raw - raw_before_pause_call) / units_per_second
 *
 * The audio counter is read at the same instant as the Stopwatch, so the
 * frame gap between the last forwarded frame and the gate tick is included
 * automatically. The 14 ms settled read is still logged as anchor_v17 so the
 * two candidates can be compared pause by pause.
 *
 * The handle at musicObject + 0xbc can be passed to FUN_0132cf00, which
 * returns the raw 64-bit playback counter under the player lock. The game's
 * own converter FUN_0132ce48 divides that counter by 1000 and FUN_013eab40
 * pairs it with the scale 1000, so the counter is expected to run at 1000
 * units per second, but v18 measures the real ratio (raw delta / scene clock
 * delta) instead of trusting the expectation. Only that ratio matters: the
 * absolute counter origin is arbitrary, so every phase value below is a
 * difference against the first sample of the run.
 *
 * Per pause v18 records:
 *   - audio raw and Stopwatch right before FUN_0132f5a1(1);
 *   - audio raw immediately after FUN_0132f5a1(1);
 *   - audio raw after the 14 ms settle wait (the actual stop latency);
 *   - the first raw value that stays frozen for three reads, which gives the
 *     measured stop position (audio_stop_total_ms) and the derived anchor
 *     (anchor_measured_elapsed);
 *   - audio raw while paused, every AUDIO_PAUSE_SAMPLE_MS, to prove it stops;
 *   - audio raw right before the base write and right after FUN_0132f5a1(0);
 *   - scene+0x300, t134/t138/t13c/t140/t144 and the audio counter on 20
 *     forwarded frames after the resume, with the per-frame deltas;
 *   - a "pause_phase_summary" line with
 *       phase_gain_ms = phase_at_trace_end - phase_at_previous_trace_end
 *     (the first pause uses phase_at_call_s as its baseline) plus the running
 *     cumulative gain. It is NOT measured against the anchor: the resume is
 *     supposed to move the chart by the audio stop latency, and using the
 *     anchor as the baseline would report that expected move as drift.
 *     Positive means the chart ended up ahead of the music, negative means it
 *     fell behind. Only compare consecutive summaries of the same run.
 * Outside pauses it writes an audio_phase_sample line every 500 ms so the
 * drift can also be seen without pressing F8.
 *
 * v19 closes the pause/resume loop instead of estimating it.
 *
 * v17/v18 kept trying to predict where the audio stopped (fixed 14 ms, then a
 * measured raw travel). Even a perfectly measured anchor still leaves one
 * uncontrolled variable: the delay between FUN_0132f5a1(0) and the moment the
 * stream really starts moving again. That delay lets the chart clock advance
 * while the audio is still silent, and it accumulates on every resume.
 *
 * v19 therefore slaves the first frames after a resume to the audio counter:
 *   - while paused, the audio position is frozen; at resume it holds the
 *     scene clock at the pause anchor and keeps skipping the scene update
 *     until the raw counter actually moves by >= RESUME_SYNC_MIN_AUDIO_MS;
 *   - the release frame sets the Stopwatch to
 *       raw_now / units * 1000 + (elapsed_at_pause_call - audio_ms_at_call)
 *     so the scene-audio offset is exactly the offset measured while both
 *     clocks were still running, no matter how late the stream stopped or
 *     how late it restarted;
 *   - a 300 ms cap releases the hold if the counter never moves (music ended,
 *     handle changed) and logs the fallback.
 * With this, the per-pause phase gain is zero by construction instead of by
 * tuning. v18's raw/stop/phase diagnostics are all kept for verification.
 *
 * v25 never writes the sound manager at any rate. The resume path does not
 * mark the rate dirty; it only preserves the ViewTiming scale already in
 * effect for the chart clock.
 *
 * This script only replaces in-memory thunks and calls game functions. It
 * does not patch executable bytes on disk and never touches JudgeTiming.ini.
 */

const IMAGE_BASE = 0x00400000;
/*
 * v44 release: F8 is the only mod hotkey.  It opens/closes the training
 * panel; pause and rate control live on that panel (training_panel_cmd.txt),
 * so no other key is polled by this script.
 */
const VK_F8 = 0x77;
/* The game's built-in "restart this chart" key; logged as a hint only. */
const VK_TWO = 0x32;
const POLL_INTERVAL_MS = 20;
const KEY_DEBOUNCE_MS = 250;
const RATE_REPEAT_DELAY_MS = 350;
const RATE_REPEAT_INTERVAL_MS = 120;
const GATE_FRESH_MS = 250;
const HEARTBEAT_MS = 5000;
/*
 * v32 performance pass. A frame gap at or above FRAME_GAP_LOG_MS is
 * recorded (bounded) together with the age of the last log flush and the
 * last periodic sample, which is the attribution needed to tell probe
 * overhead from the game's own hitch. The gap is measured on the
 * content-clock update, which runs exactly once per frame
 * (content_clock == frame_calls in the v31 log), so it matches the
 * baseline_frame_monitor.js control run.
 */
const FRAME_GAP_LOG_MS = 40;
const FRAME_GAP_HUGE_MS = 500;
/* v36 seek: one key press moves the chart clock by this much. */
const SEEK_STEP_MS = 2000;
const SEEK_LIMIT_MS = 600000;
/*
 * v38: stop argument passed to FUN_01331e7e. The game's own six callers pass
 * 0x38..0x3e; 0x3c sits in the middle of that range. The value is only
 * logged as stop_arg; no fade or mode semantics are assumed here.
 */
const AUDIO_SEEK_STOP_ARG = 0x3c;
const FRAME_GAP_LOG_LIMIT = 120;
/* Buffered log lines are written at this cadence (no fsync). */
const LOG_FLUSH_INTERVAL_MS = 500;
const LOG_FLUSH_LINES = 40;
const RESUME_TRACE_FRAMES = 20;
const PAUSE_REQUEST_TTL_MS = 1500;
const SCENE_LIVENESS_MAX_AGE_MS = 500;
const RUN_ARM_MS = 300;
const RUN_IDLE_MS = 2000;
const RUN_RESTART_DROP_FRAMES = 90;
/*
 * A restarted attempt re-arms a few seconds after the previous one ended
 * (observed 4.8-6.0 s).  Fifteen seconds is comfortably wider than the
 * restart path and still much shorter than a real song-pick round trip.
 * This is only a secondary guard; the settle signal is what classifies the
 * boundary.
 */
const RUN_RESTART_LINK_MS = 15000;
/*
 * v43.2: the scene pointer is not a stable identity across a restart (the
 * game may build a fresh chart scene).  A "2" press captured inside the
 * previous attempt is independent evidence, so it is allowed a wider window
 * to cover a slow reload.
 */
const RUN_RESTART_KEY_MS = 30000;
const PAUSE_DRIFT_CHART_S = 0.05;
const MUSIC_POSITION_CALLER_RVA = 0x00e61616;
/*
 * v32: the music-object discovery hook fires about once per frame (v31 log:
 * position_reads 94798 for 69201 frame calls). Re-reading the music state on
 * every one of those calls allocated a record plus six pointers per frame.
 * The object only changes between songs, so re-learn at most every 250 ms.
 */
const MUSIC_LEARN_MIN_INTERVAL_MS = 250;
/*
 * v32: the 2 s audio_phase control sample is off. Since v22 it never
 * produced a usable sample (audio_samples=0 in every session), so it only
 * cost a read plus a log line every two seconds. Pause-time samples are
 * unchanged and still come from the pause paths.
 */
const AUDIO_PHASE_SAMPLE_MS = 0;
const AUDIO_PAUSE_SAMPLE_MS = 500;
const MS_PHASE_SAMPLE_MS = 1000;
/*
 * v23: read the real ADX2 player snapshot while a run is
 * playing. This is the only measurement that can prove whether the music
 * playback rate follows the chart rate.
 * v24: the sampling itself was never the frame-rate problem (59 samples in
 * the whole v23 session), but every sample also walks the sound tree, so it
 * is now taken every 2.5 s.
 */
/*
 * v33: off during normal play. v32's 15 s cadence was the only regular
 * frame_gap left, and every sample failed with no_playing_node. It stays
 * available for manual re-enable; rate_applied already carries the pitch
 * verification on every F9/F10.
 */
const AUDIO_RATE_SAMPLE_MS = 0;
/* One snapshot per sample; the music node is the one that matters. */
const AUDIO_RATE_MAX_NODES = 1;
const SOUND_TREE_MAX_NODES = 8;
const SOUND_TREE_MAX_DEPTH = 8;
/*
 * v22 diagnostic isolation. FUN_0132ce48 (the direct ms probe) calls
 * FUN_0132cf00, which can reach FUN_01332214 and populate the cache v21
 * reads. Keep the raw path off so the pause/resume algorithm in this build
 * behaves exactly like v21 (no audio measurement, resume sync skipped).
 */
const AUDIO_RAW_PATH_ENABLED = false;
/*
 * v32: FUN_013eab40 (CriManaSoundAtomEx vtable +0x24) observer is diagnostic
 * only - nothing reads its counters to make a decision - and it ran a Date.now
 * plus several memory reads on every game call. Off in the performance build.
 */
const MS_TIME_GETTER_OBSERVER = false;
const AUDIO_UNITS_HINT = 1000;
const AUDIO_RAW_INVALID = 0xffffffffffffffffn;
/*
 * Real ADX2 stop detection: read the counter every 2 ms and accept the stop
 * once three consecutive reads report the same value and those reads span at
 * least AUDIO_STOP_STABLE_SPAN_MS. The span guard matters because a counter
 * with 1 ms resolution can repeat a value by chance when two reads land
 * inside the same millisecond; three reads spread over 4+ ms cannot. The 2 ms
 * step also keeps the player lock from being hammered every millisecond while
 * ADX2 is still applying the pause. The 120 ms budget is far beyond the
 * observed 13..15 ms latency, so a timeout means the counter never froze and
 * the caller must not trust any anchor derived from it.
 */
const AUDIO_STOP_POLL_MS = 120;
const AUDIO_STOP_POLL_STEP_MS = 2;
const AUDIO_STOP_STABLE_READS = 3;
const AUDIO_STOP_STABLE_SPAN_MS = 4;

/*
 * Pause anchor.
 *
 * v17 waits PAUSE_ANCHOR_SETTLE_MS after FUN_0132f5a1(1) and uses that
 * Stopwatch value as the anchor, assuming the stream stops exactly 13..15 ms
 * after the call. v18 now derives the anchor from the measured audio travel
 * instead (see anchor_measured_elapsed in beginPauseOnThread) and keeps this
 * 14 ms sample only as `anchor_v17_elapsed` for comparison. If the ADX2
 * counter is unreadable the v17 value is still used as the fallback.
 * PAUSE_ANCHOR_EXTRA_MS stays a fine trim on top of whichever anchor wins:
 *   chart still behind the music  -> raise it;
 *   chart now ahead of the music  -> lower it (negative values allowed).
 */
const PAUSE_ANCHOR_READS = 2;
const PAUSE_ANCHOR_SETTLE_MS = 14;
const PAUSE_ANCHOR_EXTRA_MS = 0;

/*
 * Resume sync gate (v19). After FUN_0132f5a1(0) the scene clock is held until
 * the raw playback counter has actually advanced, then re-anchored to the
 * audio position with the offset measured before the pause.
 */
const RESUME_SYNC_MIN_AUDIO_MS = 0.75;
const RESUME_SYNC_MAX_HOLD_MS = 300;
const RESUME_SYNC_MAX_ACCEPTED_MS = 200;
const RESUME_SYNC_HOLD_TOLERANCE_MS = 100;

/*
 * Training playback rate. The engine multiplies manager[+0x10] by
 * manager[+0x0C] when manager[+4] is non-zero, so rate == 1.0 restores the
 * constructor defaults instead of writing a multiplier.
 */
const VIEW_TIMING_GLOBAL_VA = 0x01cb9f50;
const VIEW_TIMING_VTABLE = 0x019158dc;
const RATE_MIN = 0.1;
const RATE_MAX = 2.0;
const RATE_STEP = 0.05;

/*
 * v31: visual note speed lives at owner+0x354, where owner = *(0x01cb96cc).
 * FUN_00dd1500 loads that global into ESI and stores the player setting
 * through FUN_00b44120; FUN_00b44120 is a pure store and the note placement
 * code multiplies by this field every frame, so it is safe to rewrite
 * whenever the training rate changes. v30 wrongly used the scene gate
 * object, whose +0x354 is unrelated heap data. See the file header.
 */
const SCENE_NOTE_SPEED = 0x354;

/*
 * Note bookkeeping inside the NotesManager singleton (the object at
 * *(0x01cb96cc), which also owns scene clock +0x300 and note speed +0x354).
 *
 * The +0x2DC vector is the note-group vector: notes-manager-reset.log shows
 * FUN_00b43a60 destroying every element through vtable +8 and then setting
 * +0x2E0 = +0x2DC, and v34's runtime dump shows 11 elements with 8 distinct
 * vtables - i.e. one object per note class, not one per note.
 *
 * v35 field offsets come from the decompile of FUN_00c444b0
 * (void __fastcall f(int *param_1)): it compares
 *   *(float *)(0x01cb96cc + 0x300) - (float)param_1[0x24]
 * against (float)param_1[0x48] / param_1[0x49] and stores a state in
 * param_1[0x3A]. Because param_1 is an int*, those indices are byte offsets
 * 0x90, 0x120, 0x124 and 0xE8. v34 wrongly read +0x24/+0x48/+0x49/+0x3A as
 * bytes and produced pointer garbage. Do not go back to the index values.
 */
const NOTE_POOL = {
  begin: 0x2dc,
  end: 0x2e0,
  capacity: 0x2e4,
  sceneClock: 0x300,
  seekBase: 0x3ac,
  startTime: 0x90,
  state: 0xe8,
  expireNormal: 0x120,
  expireHold: 0x124,
  laneCount: 0x88,
  laneStart: 0x8c,
  maxNotes: 20000,
};

/*
 * ADX2 sound manager probe (read-only). Evidence:
 * ghidra-persistent/sound-rate-instruction-dump.log holds the real x86:
 *   01261654 MOVSS XMM0,[ESI+0x1f4]
 *   0126165c MULSS XMM0,[EBX+0x4c]
 *   01261667 PUSH  [EBX+0x0c]
 *   0126166a CALL  thunk_FUN_01331730
 *   01261672 MOV   byte [ESI+0x1ef],0
 * ESI is the manager, EBX is entry+0x18.
 *
 * v14 instance chain (ghidra-persistent/sound-owner-*.log):
 *   00A9AC7C MOV ECX,ESI        ; ESI = *(0x01CB7378) = SoundManager owner
 *   00A9AC9E CALL 0x0045CB2B    ; FUN_01257940(owner, setup)
 *   FUN_01257940 frees [owner+4], allocates 0x248, builds Adx2Driver and
 *   stores it back at [owner+4]; the owner itself is a 0x10 byte singleton
 *   (FUN_00A99890 -> thunk_FUN_01256ac0, vftable sound::SoundManager).
 */
const SOUND_PROBE = {
  ownerGlobalVa: 0x01cb7378,
  ownerDriver: 0x04,
  legacyWrapperVa: 0x01ca0e58,
  managerVtable: 0x019a5d78,
  chainHead: 0x1e4,
  refreshFlag: 0x1ef,
  alternateFlag: 0x1f0,
  rate: 0x1f4,
  latch: 0x1f8,
  entryPlayback: 0x0c,
  entryRateScale: 0x4c,
  entryForceFlag: 0x50,
};

/*
 * One node of the sound manager's playback tree, confirmed against the
 * decompile of FUN_01261560:
 *   piVar8[9]  = node+0x24 playback          (rate wrapper argument)
 *   piVar8[10] = node+0x28 handle            (snapshot argument)
 *   piVar8[0xc]= node+0x30 player snapshot   (0x28 bytes)
 *   piVar8[0x16]=node+0x58 status            (2 == playing)
 *   piVar8[0x19]=node+0x64 node rate (float)
 *   piVar8[0x1a]=node+0x68 force-send flag
 *   node+0xb1  = refresh snapshot flag
 *   piVar8[0x2d]=node+0xb4 cached handle (FUN_0132efa6(playback))
 */
const SOUND_NODE = {
  left: 0x00,
  parent: 0x04,
  right: 0x08,
  color: 0x0d,
  playback: 0x24,
  handle: 0x28,
  snapshot: 0x30,
  snapshotSize: 0x28,
  status: 0x58,
  rate: 0x64,
  force: 0x68,
  refresh: 0xb1,
  cachedHandle: 0xb4,
};

/*
 * FUN_01331730 does FUN_0137838e(*(u32*)(playback + 0xb4), 0, value), so the
 * rate parameter table hangs off the playback object, not off the map node.
 * The numeric offset matches SOUND_NODE.cachedHandle by coincidence.
 */
const RATE_PARAM_TABLE = 0xb4;
const RATE_PARAM_COUNT = 0x2a4;
/*
 * CRI player parameter ids, confirmed by disassembly rather than by trial:
 *   id 0 -> criAtomExPlayer_SetVolume   (FUN_01331730)
 *   id 3 -> criAtomExPlayer_SetPitch    (FUN_01330f4c)
 * Pitch is the varispeed input: CRI resamples the voice, so the audible
 * speed and the reported playback position both scale with it.
 *
 * v28: the stored value is in CENTS, not a ratio. FUN_013464e5 reads the
 * slot and returns pow(2.0, cents * 1/1200); constants DAT_01924398 = 2.0
 * (double) and DAT_019b929c = 8.3333335e-4 (float, 1/1200) confirm it.
 */
const MUSIC_PITCH_PARAM_ID = 3;
const PITCH_CENTS_PER_OCTAVE = 1200;

/*
 * v28: final pitch clamp. FUN_0134c7f5 and FUN_0134d084 both compute the
 * voice pitch and then reduce it to 1.0 unless voice+0x1e4 == 1 and the
 * value is below DAT_01cea25c. The master pitch global is written by
 * FUN_0134bbb6(cents) = pow(2, cents/1200) and is read only by those two
 * clamps, so it is an upper bound on the applied pitch, not a multiplier.
 */
const ENGINE_PITCH_MASTER_VA = 0x01cea25c;
const ENGINE_PITCH_UNITY_VA = 0x01795680;
/*
 * v29: observation only. v28 wrote 1 here, but the live value was a heap
 * pointer (0x2B023568) and the write crashed the game. Never write it.
 */
const VOICE_PITCH_ENABLE = 0x1e4;
const VOICE_BYTE_1E8 = 0x1e8;
const VOICE_BYTE_1E9 = 0x1e9;
const VOICE_INT_1EC = 0x1ec;
const VOICE_BYTE_1FA = 0x1fa;
const VOICE_BYTE_1FB = 0x1fb;
const VOICE_PITCH_DESC = 0x3c;
const VOICE_PITCH_DESC_BASE = 0x3c + 0x28;

/* v28: ratio <-> cents, the only conversion the CRI slot understands. */
function rateToPitchCents(rate) {
  return PITCH_CENTS_PER_OCTAVE * Math.log2(rate);
}

function pitchCentsToRate(cents) {
  return Math.pow(2, cents / PITCH_CENTS_PER_OCTAVE);
}
/* player+0xa7 blocks SetPitch when set ("audio synced time calculation"). */
const PLAYER_SYNC_TIME_FLAG = 0xa7;

/*
 * v27: writing id 3 into *(musicObject+0xb4) only edits the stored table.
 * The game copies that table into each voice's inner player through
 * FUN_01331f0e(musicObject):
 *   lock -> walk *(musicObject+0xa8) {voice=*node, next=*(node+4)}
 *        -> FUN_013505ac(voice, *(musicObject+0xb4)) -> unlock
 * FUN_013505ac skips a voice whose +0x7a byte is non-zero, applies the whole
 * table to *(voice+0x44), then restores that player's +0xf4 and rewrites
 * id 0x90. Parameter id 3 lands in the ((player+0x10c) + 4) slot.
 *
 * v27 therefore calls FUN_01331f0e(musicObject) once per user rate change,
 * after the id 3 write, and records the voice chain before/after so the log
 * can prove whether the table reached a live voice.
 */
const MUSIC_VOICE_HEAD = 0xa8;
/* v38 voice fields used by the audio-seek verification. */
const MUSIC_VOICE_FLAGS = 0x4c;
const MUSIC_VOICE_SLOT_76 = 0x76;
/* musicObject fields: paused byte and the 64-bit play start time (ms). */
const MUSIC_PAUSED_FLAG = 0xa5;
const MUSIC_START_TIME_LO = 0x98;
const MUSIC_START_TIME_HI = 0x9c;
const VOICE_INNER_PLAYER = 0x44;
const VOICE_SKIP_FLAG = 0x7a;
const INNER_PITCH_SLOT_BLOCK = 0x10c;
const INNER_SAVED_FLOAT = 0xf4;
const INNER_PITCH_SLOT_OFFSET = 4;
const VOICE_CHAIN_MAX = 12;
const VOICE_CHAIN_LOG_MAX = 8;

/*
 * v44 release: the host rewrites the placeholder below to the runtime
 * directory before the script is loaded (the launcher passes
 * %LOCALAPPDATA%\CHUNITHM-TrainingHook).  Keeping the path out of this file
 * means the release does not depend on where it was built.
 */
const TRAINING_RUNTIME_DIR = "__TRAINING_RUNTIME_DIR__";
const LOG_PATH = TRAINING_RUNTIME_DIR + "\\training_probe.log";

const VAS = {
  sceneThunk: 0x00443135,
  sceneUpdate: 0x00dd42d0,
  sceneFinish: 0x00dd3bd0,
  scenePartyWait: 0x00dd4130,
  frameUpdate: 0x00dda6f0,
  fixedStep: 0x00dd9600,
  contentClock: 0x00dd7720,
  sceneData: 0x01cb96cc,
  stopwatchElapsed: 0x0042d2ae,
  playbackPosition: 0x0132efa6,
  pauseMusic: 0x0132f5a1,
  audioPosition: 0x0132cf00,
  rawCounter: 0x01332214,
  msTimeGetter: 0x013eab40,
  msWrapper: 0x0132ce48,
  rateWrapper: 0x01331730,
  rateParamWrite: 0x013783cc,
  rateCommit: 0x01331f0e,
  pitchCommit: 0x01331f0e,
  audioSnapshot: 0x0132c894,
  audioStop: 0x01331e7e,
  audioSeekSet: 0x013314bc,
  audioVoiceStart: 0x013317ff,
};

const gameModule = Process.getModuleByName("chusanApp.exe");
const user32 = Process.getModuleByName("user32.dll");

function moduleVa(va) {
  return gameModule.base.add(va - IMAGE_BASE);
}

const addresses = {};
for (const name of Object.keys(VAS)) {
  addresses[name] = moduleVa(VAS[name]);
}

const GetAsyncKeyState = new NativeFunction(
  user32.getExportByName("GetAsyncKeyState"),
  "int16",
  ["int"],
  "stdcall",
);
const GetForegroundWindow = new NativeFunction(
  user32.getExportByName("GetForegroundWindow"),
  "pointer",
  [],
  "stdcall",
);
const GetWindowThreadProcessId = new NativeFunction(
  user32.getExportByName("GetWindowThreadProcessId"),
  "uint32",
  ["pointer", "pointer"],
  "stdcall",
);

/*
 * FUN_00dd42d0 is __fastcall(this): the scene object arrives in ECX.
 */
const originalSceneUpdate = new NativeFunction(
  addresses.sceneUpdate,
  "void",
  ["pointer"],
  "fastcall",
);
const callPauseMusic = new NativeFunction(
  addresses.pauseMusic,
  "void",
  ["pointer", "int"],
);
const callStopwatchElapsed = new NativeFunction(
  addresses.stopwatchElapsed,
  "int",
  ["pointer"],
  "fastcall",
);
/*
 * FUN_0132cf00(handle) is __cdecl: the playback handle is the only stack
 * argument and the function ends with a plain RET. The game locks the player
 * internally (thunk_FUN_013256b4 / thunk_FUN_013257bc), so this must only be
 * called from the game thread, which is where the scene gate already runs.
 */
const callAudioPosition = new NativeFunction(
  addresses.audioPosition,
  "uint64",
  ["uint32"],
);
/*
 * FUN_0132ce48(handle) is the game's own __cdecl millisecond wrapper:
 * it calls FUN_0132cf00(handle), divides the microsecond counter by 1000
 * and returns u32 milliseconds (0 when the counter is <= 0). This is the
 * function FUN_013eab40 calls for the playback position.
 *
 * v22 calls it directly, read-only, only from the game thread.
 */
const callMsWrapper = new NativeFunction(
  addresses.msWrapper,
  "uint32",
  ["uint32"],
);

/*
 * FUN_0132c894(handle, out) is __cdecl: prologue reads [ebp+8] then
 * [ebp+0xc], and the body zeroes 0x28 bytes before filling the player
 * snapshot. It takes the same player lock as FUN_0132cf00, so this is only
 * called from the game thread, at most every 2.5 s, never during pause.
 */
const callAudioSnapshot = new NativeFunction(
  addresses.audioSnapshot,
  "void",
  ["uint32", "pointer"],
);
const audioSnapshotOut = Memory.alloc(SOUND_NODE.snapshotSize);

/*
 * v26: FUN_013783cc(block, id, value) is __cdecl and only edits the
 * player's parameter table ({u16 id, u32 value} entries, count at
 * block+0x2a4). It is the function the game's own SetVolume / SetPitch
 * wrappers call. The sound thread also uses the table, so this is only
 * invoked from the scene gate, i.e. on the game thread, and only when the
 * user changes rate.
 */
const callMusicParamWrite = new NativeFunction(
  addresses.rateParamWrite,
  "int",
  ["pointer", "int", "float"],
);

/*
 * v27: FUN_01331f0e(player) is __cdecl, returns void, takes the player lock
 * itself and walks the voice list at player+0xa8. Called only from the scene
 * gate (game thread) and only on a user rate change, so the extra lock and
 * list walk cannot run per frame.
 */
const callPitchCommit = new NativeFunction(
  addresses.pitchCommit,
  "void",
  ["pointer"],
);

/*
 * v38 audio seek chain. FUN_01331e7e / FUN_013314bc / FUN_013317ff are
 * __cdecl and all end with a plain RET; the first and third take the player
 * lock themselves. They are invoked only from the scene gate (game thread),
 * at most once per seek-bearing resume.
 */
const callAudioStop = new NativeFunction(
  addresses.audioStop,
  "void",
  ["pointer", "int"],
);
const callAudioSeekSet = new NativeFunction(
  addresses.audioSeekSet,
  "void",
  ["pointer", "int", "int"],
);
const callAudioVoiceStart = new NativeFunction(
  addresses.audioVoiceStart,
  "uint32",
  ["pointer"],
);

const windowPid = Memory.alloc(4);

const counters = {
  sceneCalls: 0,
  sceneSkipped: 0,
  sceneForwarded: 0,
  sceneBodyCalls: 0,
  finishCalls: 0,
  finishCallsDuringPause: 0,
  partyWaitCalls: 0,
  partyWaitCallsDuringPause: 0,
  frameCalls: 0,
  frameCallsDuringPause: 0,
  fixedStepCalls: 0,
  fixedStepCallsDuringPause: 0,
  contentClockCalls: 0,
  contentClockCallsDuringPause: 0,
  positionReads: 0,
  callerMatches: 0,
  musicCandidateChanges: 0,
  musicPauseCalls: 0,
  musicPauseFailures: 0,
  musicResumeCalls: 0,
  musicResumeFailures: 0,
  audioSeekApplies: 0,
  audioSeekSkips: 0,
  audioSeekFailures: 0,
  stopwatchReadFailures: 0,
  stopwatchAdjustments: 0,
  stopwatchAdjustmentFailures: 0,
  sceneBodyCallsDuringPause: 0,
  bodySameObjectDuringPause: 0,
  bodyOtherObjectDuringPause: 0,
  sceneBodySkipped: 0,
  sceneBodySkipFailures: 0,
  sceneForwardFailures: 0,
  pauseDrifts: 0,
  pauseObjectSwitches: 0,
  pauseRejected: 0,
  foreignAborts: 0,
  runStarts: 0,
  runEnds: 0,
  runRejects: 0,
  pauseDiscards: 0,
  rateApplies: 0,
  rateRestores: 0,
  rateWriteFailures: 0,
  resumeSyncHolds: 0,
  resumeSyncReleases: 0,
  resumeSyncFallbacks: 0,
  resumeSyncAdjustments: 0,
  resumeSyncAdjustFailures: 0,
  msProbeCalls: 0,
  msProbeFailures: 0,
  msWrapperCalls: 0,
  msWrapperZero: 0,
  msWrapperHandleChanges: 0,
  msWrapperFailures: 0,
  msGetterCalls: 0,
  msGetterZero: 0,
  msGetterHandleMinusOne: 0,
  msGetterFailures: 0,
  rateWrapperCalls: 0,
  rateWrapperLogs: 0,
  rateParamWriteCalls: 0,
  rateParamId0Writes: 0,
  rateParamId0LastValue: null,
  rateCommitCalls: 0,
  rateCommitLogs: 0,
  audioSnapshotGameCalls: 0,
  audioSnapshotGameLogs: 0,
  audioRateSamples: 0,
  audioRateLookupFailures: 0,
  audioRateCallFailures: 0,
  frameGaps40: 0,
  frameGaps80: 0,
  frameGapsHuge: 0,
  frameGapMaxMs: 0,
  frameGapLogged: 0,
  logLines: 0,
  logFlushFailures: 0,
};

let sessionActive = false;
let runActive = false;
let runObject = null;
let runT = 0;
let runIndex = 0;
/*
 * v43.3: the panel's "第 x 首" is the game's in-match track (1..3), not the
 * cumulative run counter.  runIndex stays the log/boundary counter; trackIndex
 * is predicted from the previous settle and corrected by the track argument
 * of the settle function itself.
 */
let trackIndex = 1;
let runTrainingUsed = false;
/*
 * v43 (2026-12-07): restart vs next-track tracking.
 *
 * Pressing the game's restart key ("2") tears the chart down and re-arms the
 * same chart.  The scene pointer is NOT a reliable identity: the log shows
 * 0x6e250580 serving run 6, a restart (run 7) and a later fresh play (run 8).
 * What IS reliable is the settle hook: every completed track calls
 * FUN_00b2a000 once, while a restarted attempt never reaches settle.  So a
 * run that ended without a settle, followed by a new run on the same scene
 * object within RUN_RESTART_LINK_MS, is the same track restarted.
 *
 * v43.2 adds a second, independent signal: a "2" press seen during the
 * previous attempt.  If the chart scene was rebuilt on restart, the pointer
 * test fails and the track would be misread as a new one - which drops the
 * void latch.  The key press is what the user actually did, so it widens the
 * window to RUN_RESTART_KEY_MS and ignores the pointer.
 */
let trackAttempt = 0;
let lastRunStartMs = 0;
let lastRunEnd = null;
/*
 * v43.1: the rate is per-track, not per-attempt.  A run always hands the
 * game back at 1.00x when it ends, but if the next run turns out to be the
 * same track restarted ("2") the rate the user had set is re-applied.  Only
 * a real track change drops it.
 */
let pendingRestartRate = null;
let settleCount = 0;
let lastSettleAtMs = 0;
let lastSettleTrack = null;
let lastSettleMusicId = null;
let lastSettleDifficulty = null;
let restartKeyWasDown = false;
let restartKeySeenRun = 0;
let restartKeySeenAtMs = 0;
/*
 * Per-run latch that survives endRunOnThread and is consumed by the settle
 * rollback hooks.  Opening the training panel (F8), pausing or changing the
 * rate during a run all raise it.  A same-track restart (game key "2") keeps
 * it, because the restarted chart is still the same track and must not be
 * uploaded.  beginRunOnThread clears it only when a different track really
 * starts; the settle hook clears it after rolling the track back.
 */
let runTrainingArmed = false;
/*
 * Training panel IPC state.  F8 toggles trainingPanelVisible; the external
 * training-panel.ps1 window mirrors training_panel_state.txt.  The panel
 * appends commands to training_panel_cmd.txt and this script consumes them.
 */
let trainingPanelVisible = false;
let trainingPanelLastWriteMs = 0;
let trainingPanelLastStateText = "";
let trainingPanelLastCmdPollMs = 0;
let trainingPanelLastCmdSeq = 0;
let trainingPanelLastCmdChars = 0;
let trainingPanelWriteFailures = 0;
let pauseActive = false;
let pausedAtMs = 0;
let lastF8ActionMs = 0;
let f8WasDown = false;
/*
 * v37 seek state. No hotkey feeds it since v44 (F1/F2 were removed), so it
 * stays at zero; the resume path still folds it in so the Stopwatch write
 * keeps the same shape. The sign is flipped at the write because the
 * Stopwatch base is a start timestamp (see header).
 */
let lastSeekKeyMs = 0;
let pendingSeekMs = 0;
let pendingSeekPresses = 0;
let lastSeekAppliedMs = 0;
/* Target chart position (seconds) of the last applied seek, for verification. */
let lastSeekTargetS = null;
/*
 * v37: a seek moves the chart clock by seconds at once. The run tracker
 * reads a big backwards step as "chart restarted", which v36's log shows
 * really happened (run 21 -> 22 -> 23 at the seek resumes, which also reset
 * run_training_used). Rebase the tracker on the next tick instead.
 */
let seekRunResyncPending = false;

let lastSceneObject = null;
let lastSceneAtMs = 0;
let pausedObject = null;
let pausedSceneObject = null;
let lastBodySelf = null;
let lastBodyReturn = null;

let pauseRequested = false;
let pauseRequestedAtMs = 0;
let resumeRequested = false;
let resumeRequestedAtMs = 0;
let resumeRequestReason = "";
let foreignAbortLogged = false;
let bodyGateLogged = false;
let bodySkipConfirmed = false;

let musicObject = null;
let musicObjectLearnedAtMs = 0;

let pauseStartElapsed = null;
let pauseFirstElapsed = null;
let pauseAnchorWallGapMs = 0;
let pauseFrameAnchorElapsed = null;
let pauseFrameAnchorAtMs = 0;
let pauseTimelineStart = null;
let resumeTraceObject = null;
let resumeTraceRemaining = 0;
let resumeTraceAnchorElapsed = null;
let resumeTracePauseElapsedMs = null;
let resumeElapsedBeforeAdjust = null;
let resumeElapsedAfterAdjust = null;
let resumeBaseBeforeAdjust = null;
let resumeBaseAfterAdjust = null;
let replacementsInstalled = false;
let sceneGate = null;
let resumeInProgress = false;
let pendingSessionStop = false;
/*
 * Active resume sync gate. Non-null between FUN_0132f5a1(0) and the frame
 * where the raw audio counter has visibly moved again.
 */
let resumeSync = null;

/*
 * Cached audio position from the observer at FUN_0132EFA6.
 * Updated on every call from the known music caller (FUN_01261616),
 * regardless of pause state, so the pause/resume paths always see the
 * freshest counter value without calling any game function directly.
 */
let lastAudioPositionCache = null;
/* v32: precomputed caller address for the per-frame music position hook. */
let musicPositionCallerAddress = null;
/*
 * v22 ms diagnostics. None of this feeds the pause/resume math; it only
 * records what the game's own millisecond functions return.
 */
let msProbeInCall = false;
let msPhaseLastSampleAtMs = 0;
let msWrapperLastMs = null;
let msWrapperLastHandle = null;
let msWrapperFirstLogged = false;
let msWrapperLastZeroLogged = false;
let msWrapperHandleLogWallMs = 0;
let msGetterHandleChanges = 0;
let msGetterLastHandle = null;
let msGetterLastMs = null;
let msGetterFirstLogged = false;
let msGetterLastProgressWallMs = 0;
let msGetterHandleLogWallMs = 0;

/*
 * Playback rate state.
 *
 * targetRate is what the user asked for. appliedRate is what is currently
 * written into the game (1.0 when nothing is written). viewTimingSaved holds
 * the untouched original fields of one ViewTimingManager instance so they can
 * be restored, and is invalidated whenever the instance pointer changes.
 */
let targetRate = 1.0;
let appliedRate = 1.0;
let rateDirty = false;
/* v26: the pitch currently written into the music player, or null. */
let pitchRateWritten = null;
let viewTimingSaved = null;
/*
 * v31: the player's untouched note speed for the current owner object.
 * { object, original, written } is learned on the first rate change of a
 * run and dropped on restore or whenever the owner object changes.
 *
 * noteSpeedOrphan remembers a saved entry whose run-end restore could not
 * be written. If the same owner object still holds the value we wrote on
 * the next rate change, the true original is recovered from the orphan
 * instead of being re-learned from our own compensation.
 */
let noteSpeedSaved = null;
let noteSpeedOrphan = null;
let lastRateApplyAttemptMs = 0;
let lastRateFailLogMs = 0;
let lastClockLeaveWallMs = 0;
let lastClockLeaveScene = null;
let lastClockLeaveT13c = null;
/* v32 frame-gap watchdog state (measured on the per-frame clock hook). */
let lastHeartbeatWallMs = 0;

function readSceneClock() {
  try {
    const scene = ptr(addresses.sceneData.readPointer());
    if (scene.isNull()) {
      return null;
    }
    return scene.add(0x300).readFloat();
  } catch (_) {
    return null;
  }
}

/*
 * v37: the chart clock lives at +0x300 on the NotesManager singleton
 * (addresses.sceneData), and counts 60 Hz ticks (v34: +60.09 per wall
 * second), so seconds = clock / 60. v36 read +0x300 on the scene gate
 * object instead, which reads 0 while paused; seek_queued logged
 * chart_seconds=0 because of it. Use the singleton.
 */
function sceneClockDetail() {
  const clock = readSceneClock();
  if (clock === null) {
    return "chart=unreadable";
  }
  return (
    `scene_clock=${formatNumber(clock)} ` +
    `chart_seconds=${formatNumber(clock / 60)}`
  );
}
let lastSoundManager = null;
let soundManagerSwitches = 0;
let pendingStopReason = "";
let pauseDriftLogged = false;
let pauseStalledLogged = false;
const sceneLiveness = { object: null, lastT13c: null, lastAdvanceAtMs: 0 };
const runState = { object: null, lastT: 0, advancingTicks: 0, sinceMs: 0 };

function hex(value) {
  try {
    return ptr(value).toString();
  } catch (_) {
    return String(value);
  }
}

function pointerOrQuestion(value) {
  return value === null ? "?" : hex(value);
}

function samePointer(left, right) {
  if (left === null || right === null) {
    return false;
  }
  /*
   * v32: compare NativePointers directly. The old version formatted both
   * sides with hex() - two string allocations - and this helper is called
   * several times per frame.
   */
  try {
    if (typeof left.equals === "function") {
      return left.equals(right);
    }
  } catch (_) {
    /* fall through to the converting path */
  }
  try {
    return ptr(left).equals(ptr(right));
  } catch (_) {
    return false;
  }
}

function addonRva(address) {
  try {
    return address.sub(gameModule.base).toUInt32();
  } catch (_) {
    return null;
  }
}

function foregroundInfo() {
  const window = GetForegroundWindow();
  if (window === null || window.isNull()) {
    return { window: "0x0", pid: null, own: false };
  }
  GetWindowThreadProcessId(window, windowPid);
  const pid = windowPid.readU32();
  return { window: window.toString(), pid, own: pid === Process.id };
}

function foregroundDetail() {
  const foreground = foregroundInfo();
  return (
    `foreground_window=${foreground.window} ` +
    `foreground_pid=${foreground.pid === null ? "?" : foreground.pid} ` +
    `foreground_is_game=${foreground.own}`
  );
}

/*
 * v32 buffered logging.
 *
 * v31 wrote every line as open + write + flush (fsync) + close, and echoed
 * the same multi-kilobyte string to the host console. Both happen while
 * the Frida script lock is held, so a slow write or a slow console window
 * stalls whichever game thread fired the hook. The v31 log shows the cost
 * directly: 5-10 lines per 5 s window averaged 99.4 fps, 11-30 lines 87.0,
 * 31+ lines 18.6.
 *
 * v32 keeps one File handle open, appends lines to a memory buffer, and
 * writes the joined buffer at most every LOG_FLUSH_INTERVAL_MS or every
 * LOG_FLUSH_LINES lines. fsync (File.flush) runs only when an urgent event
 * is logged, so a crash can still leave the interesting tail on disk.
 * Console echo is limited to a short event whitelist and truncated, so the
 * host console no longer receives one full status line per sample.
 */
let logHandle = null;
let logBuffer = [];
let logPendingLines = 0;
let lastLogFlushWallMs = 0;
let lastLogSyncWallMs = 0;
let logEchoedSamples = 0;

/* Events worth an immediate fsync: boundaries, hotkeys, failures. */
const LOG_URGENT_EVENTS = {
  probe_loaded: 1,
  session_started: 1,
  session_stopped: 1,
  run_started: 1,
  run_ended: 1,
  f7_ignored: 1,
  f8_ignored: 1,
  f8_pause: 1,
  f8_resume: 1,
  f12_disabled: 1,
  training_armed: 1,
  restart_key_seen: 1,
  rate_hard_reset: 1,
  rate_restart_restored: 1,
  rate_restart_dropped: 1,
  rate_restored: 1,
  rate_target_reset: 1,
  scene_body_skip_failed: 1,
  scene_forward_error: 1,
  note_pool_dump: 1,
  note_pool_time: 1,
  note_pool_summary: 1,
  seek_applied: 1,
  seek_discarded: 1,
  run_resynced: 1,
};

/* Events worth echoing to the host console (truncated). */
const LOG_ECHO_EVENTS = {
  probe_loaded: 1,
  session_started: 1,
  session_stopped: 1,
  run_started: 1,
  run_ended: 1,
  f7_ignored: 1,
  f8_ignored: 1,
  f8_pause: 1,
  f8_resume: 1,
  f12_disabled: 1,
  rate_applied: 1,
  rate_restored: 1,
  rate_target_reset: 1,
  scene_body_skip_failed: 1,
  scene_forward_error: 1,
  frame_gap: 1,
  note_pool_summary: 1,
  seek_queued: 1,
  seek_applied: 1,
  seek_ignored: 1,
  seek_discarded: 1,
  run_resynced: 1,
};

function openLogHandle() {
  if (logHandle !== null) {
    return logHandle;
  }
  try {
    logHandle = new File(LOG_PATH, "a");
  } catch (_) {
    logHandle = null;
  }
  return logHandle;
}

function flushLog(forceSync) {
  if (logPendingLines === 0) {
    return;
  }
  const text = logBuffer.join("");
  const lines = logPendingLines;
  logBuffer = [];
  logPendingLines = 0;
  const handle = openLogHandle();
  if (handle === null) {
    counters.logFlushFailures += 1;
    return;
  }
  try {
    handle.write(text);
    lastLogFlushWallMs = Date.now();
    if (forceSync) {
      handle.flush();
      lastLogSyncWallMs = lastLogFlushWallMs;
    }
    counters.logLines += lines;
  } catch (_) {
    counters.logFlushFailures += 1;
    try {
      handle.close();
    } catch (_) {
      /* best-effort */
    }
    logHandle = null;
  }
}

function appendLog(event, detail) {
  const line =
    `${new Date().toISOString()} event=${event} pid=${Process.id} ` +
    `base=${hex(gameModule.base)} detail=${detail || ""}\n`;
  logBuffer.push(line);
  logPendingLines += 1;
  if (LOG_URGENT_EVENTS[event] === 1) {
    flushLog(true);
  } else if (logPendingLines >= LOG_FLUSH_LINES) {
    flushLog(false);
  }
  if (LOG_ECHO_EVENTS[event] === 1) {
    const text = detail || "";
    console.log(
      `[CHUNI-V38] ${event} ${text.length > 200 ? `${text.slice(0, 200)}...` : text}`,
    );
  }
}

function countersDetail() {
  return (
    `scene_calls=${counters.sceneCalls} ` +
    `scene_skipped=${counters.sceneSkipped} ` +
    `scene_forwarded=${counters.sceneForwarded} ` +
    `scene_body=${counters.sceneBodyCalls} ` +
    `scene_body_during_pause=${counters.sceneBodyCallsDuringPause} ` +
    `body_same_object=${counters.bodySameObjectDuringPause} ` +
    `body_other_object=${counters.bodyOtherObjectDuringPause} ` +
    `body_skipped=${counters.sceneBodySkipped} ` +
    `body_skip_failures=${counters.sceneBodySkipFailures} ` +
    `scene_forward_failures=${counters.sceneForwardFailures} ` +
    `finish_calls=${counters.finishCalls} ` +
    `finish_during_pause=${counters.finishCallsDuringPause} ` +
    `party_wait_calls=${counters.partyWaitCalls} ` +
    `party_wait_during_pause=${counters.partyWaitCallsDuringPause} ` +
    `frame_calls=${counters.frameCalls} ` +
    `frame_during_pause=${counters.frameCallsDuringPause} ` +
    `fixed_step=${counters.fixedStepCalls} ` +
    `fixed_step_during_pause=${counters.fixedStepCallsDuringPause} ` +
    `content_clock=${counters.contentClockCalls} ` +
    `content_clock_during_pause=${counters.contentClockCallsDuringPause} ` +
    `position_reads=${counters.positionReads} ` +
    `caller_matches=${counters.callerMatches} ` +
    `music_changes=${counters.musicCandidateChanges} ` +
    `music_pause_calls=${counters.musicPauseCalls} ` +
    `music_pause_failures=${counters.musicPauseFailures} ` +
    `music_resume_calls=${counters.musicResumeCalls} ` +
    `music_resume_failures=${counters.musicResumeFailures} ` +
    `audio_seek_applies=${counters.audioSeekApplies} ` +
    `audio_seek_skips=${counters.audioSeekSkips} ` +
    `audio_seek_failures=${counters.audioSeekFailures} ` +
    `stopwatch_read_failures=${counters.stopwatchReadFailures} ` +
    `stopwatch_adjustments=${counters.stopwatchAdjustments} ` +
    `stopwatch_adjustment_failures=${counters.stopwatchAdjustmentFailures} ` +
    `pause_drifts=${counters.pauseDrifts} ` +
    `pause_object_switches=${counters.pauseObjectSwitches} ` +
    `pause_rejected=${counters.pauseRejected} ` +
    `foreign_aborts=${counters.foreignAborts} ` +
    `resume_sync_holds=${counters.resumeSyncHolds} ` +
    `resume_sync_releases=${counters.resumeSyncReleases} ` +
    `resume_sync_fallbacks=${counters.resumeSyncFallbacks} ` +
    `resume_sync_adjustments=${counters.resumeSyncAdjustments} ` +
    `resume_sync_adjust_failures=${counters.resumeSyncAdjustFailures} ` +
    `session_active=${sessionActive} ` +
    `run_active=${runActive} ` +
    `run_index=${runIndex} ` +
    `run_object=${pointerOrQuestion(runObject)} ` +
    `run_t=${formatNumber(runT)} ` +
    `run_training_used=${runTrainingUsed} ` +
    `run_starts=${counters.runStarts} ` +
    `run_ends=${counters.runEnds} ` +
    `ms_probe_calls=${counters.msProbeCalls} ` +
    `ms_probe_failures=${counters.msProbeFailures} ` +
    `ms_wrapper_calls=${counters.msWrapperCalls} ` +
    `ms_wrapper_zero=${counters.msWrapperZero} ` +
    `ms_wrapper_handle_changes=${counters.msWrapperHandleChanges} ` +
    `ms_getter_calls=${counters.msGetterCalls} ` +
    `ms_getter_zero=${counters.msGetterZero} ` +
    `ms_getter_hminus1=${counters.msGetterHandleMinusOne} ` +
    `rate_chain_hooks=off ` +
    `music_write=pitch_id_${MUSIC_PITCH_PARAM_ID} ` +
    `audio_rate_samples=${counters.audioRateSamples} ` +
    `audio_rate_lookup_failures=${counters.audioRateLookupFailures} ` +
    `audio_rate_call_failures=${counters.audioRateCallFailures} ` +
    `pause_active=${pauseActive}`
  );
}

/* ---------------------------------------------------------------- *
 * Field readers
 *
 * The scene object reached through the +0xbc thunk is the same object that
 * FUN_00dda6f0 / FUN_00dd7720 / FUN_00dd9600 receive in ECX, so one pointer
 * covers the timeline Stopwatch (+0xac), the content clock output
 * (+0x134/+0x138), the chart time used for run detection (+0x13c), the
 * previous chart time (+0x140), the accumulated chart time (+0x144) and the
 * scene state byte (+0x5f8).
 *
 * +0x4c is not a chart clock during play (it stays 0) and +0x580 is only
 * written by the unused fixed-step path, so neither is read or written.
 * ---------------------------------------------------------------- */

function readU8Safe(address) {
  try {
    return address.readU8();
  } catch (_) {
    return null;
  }
}

function readU16Safe(address) {
  try {
    return address.readU16();
  } catch (_) {
    return null;
  }
}

function readU32Safe(address) {
  try {
    return address.readU32();
  } catch (_) {
    return null;
  }
}

function readS32Safe(address) {
  try {
    return address.readS32();
  } catch (_) {
    return null;
  }
}

function readFloatSafe(address) {
  try {
    return address.readFloat();
  } catch (_) {
    return null;
  }
}

function readPointerSafe(address) {
  try {
    return ptr(address.readPointer());
  } catch (_) {
    return null;
  }
}

function formatNumber(value) {
  return value === null || value === undefined
    ? "?"
    : Number(value).toFixed(6);
}

function formatHex32(value) {
  return value === null || value === undefined
    ? "?"
    : "0x" + Number(value).toString(16).padStart(8, "0");
}

/* ---------------------------------------------------------------- *
 * Training playback rate
 *
 * DAT_01CB9F50 is a pointer global (0x00DD77C0: MOV EDI,[0x01CB9F50]).
 * Fields read here are the ones FUN_00DD7720 actually consumes:
 *   +0x04  byte   enable for the multiplier (and for the fixed-step branch)
 *   +0x0B  byte   fixed-step selector; must stay 0
 *   +0x0C  float  multiplier, constructor default 1.0
 *   +0x10  float  multiplier, constructor default 1.0
 *   +0x14  float  only read by FUN_00B442C0 as a display scale
 * ---------------------------------------------------------------- */

function resolveViewTiming() {
  const manager = readPointerSafe(moduleVa(VIEW_TIMING_GLOBAL_VA));
  if (manager === null || !pointerMapped(manager)) {
    return null;
  }
  const vtable = readU32Safe(ptr(manager));
  if (vtable === null || vtable !== VIEW_TIMING_VTABLE) {
    return null;
  }
  return manager;
}

function readViewTiming(manager) {
  if (manager === null) {
    return null;
  }
  const base = ptr(manager);
  return {
    vtable: readU32Safe(base),
    enabled: readU8Safe(base.add(0x04)),
    fixedStep: readU8Safe(base.add(0x0b)),
    c: readFloatSafe(base.add(0x0c)),
    f10: readFloatSafe(base.add(0x10)),
    f14: readFloatSafe(base.add(0x14)),
  };
}

function viewTimingDetail(state) {
  if (state === null) {
    return "view_timing=unreadable";
  }
  return (
    `vt_vtable=${formatHex32(state.vtable)} ` +
    `vt_enabled=${state.enabled === null ? "?" : state.enabled} ` +
    `vt_fixed=${state.fixedStep === null ? "?" : state.fixedStep} ` +
    `vt_c=${formatNumber(state.c)} ` +
    `vt_10=${formatNumber(state.f10)} ` +
    `vt_14=${formatNumber(state.f14)}`
  );
}

function formatRate(value) {
  return Number(value).toFixed(2);
}

function rateDetail() {
  const manager = resolveViewTiming();
  return (
    `rate_target=${formatRate(targetRate)} ` +
    `rate_applied=${formatRate(appliedRate)} ` +
    `rate_dirty=${rateDirty} ` +
    `rate_saved=${viewTimingSaved === null ? "none" : pointerOrQuestion(viewTimingSaved.object)} ` +
    `${viewTimingDetail(manager === null ? null : readViewTiming(manager))}`
  );
}

function rateCompact() {
  const manager = resolveViewTiming();
  const state = manager === null ? null : readViewTiming(manager);
  return (
    `rate_target=${formatRate(targetRate)} ` +
    `rate_applied=${formatRate(appliedRate)} ` +
    `vt=${manager === null ? "?" : pointerOrQuestion(manager)} ` +
    `vt_enabled=${state === null || state.enabled === null ? "?" : state.enabled} ` +
    `vt_c=${formatNumber(state === null ? null : state.c)} ` +
    `vt_10=${formatNumber(state === null ? null : state.f10)}`
  );
}

/*
 * v31: owner of the visual note speed. FUN_00dd1500 reads this global into
 * ESI and stores the player setting into +0x354, so it is the only object
 * whose note speed may be rewritten. It is a different allocation from the
 * scene gate object (v30 logged gate 0x717f5458 there).
 */
function resolveNoteScene() {
  const value = readPointerSafe(moduleVa(VAS.sceneData));
  if (value === null || !pointerMapped(value)) {
    return null;
  }
  return value;
}

/*
 * v31 baseline evidence: the player's visual note speed as the game set it,
 * plus the gate's unrelated +0x354 dword so the log proves the two objects
 * differ. Logged at run start, on every rate change and in the heartbeat,
 * so a value the game rewrites per frame is visible as well.
 */
function noteSpeedDetail(gateObject) {
  const scene = resolveNoteScene();
  const current =
    scene === null ? null : readFloatSafe(scene.add(SCENE_NOTE_SPEED));
  const gateValue =
    gateObject === null ||
    gateObject === undefined ||
    !pointerMapped(gateObject)
      ? null
      : readFloatSafe(ptr(gateObject).add(SCENE_NOTE_SPEED));
  return (
    `note_scene=${pointerOrQuestion(scene)} ` +
    `note_scene_same_as_gate=${
      scene !== null && samePointer(scene, gateObject) ? 1 : 0
    } ` +
    `note_speed=${formatNumber(current)} ` +
    `note_speed_base=${
      noteSpeedSaved === null ? "?" : formatNumber(noteSpeedSaved.original)
    } ` +
    `note_speed_expected=${
      noteSpeedSaved === null ? "?" : formatNumber(noteSpeedSaved.written)
    } ` +
    `note_speed_gate=${formatNumber(gateValue)} ` +
    `note_flow=constant`
  );
}

/*
 * v24: read id 0 of the music player's own parameter table. This is the
 * value FUN_01331730 writes for the music object and the exact place v23's
 * hooks watched, but it needs no Interceptor: musicObject is already
 * learned from the position reader, and table = *(musicObject+0xb4).
 */
function musicRateParamInfo() {
  if (musicObject === null || !pointerMapped(musicObject)) {
    return null;
  }
  const table = readU32Safe(ptr(musicObject).add(RATE_PARAM_TABLE));
  const info = paramTableLookup(table, 0);
  if (info === null) {
    return null;
  }
  return {
    table,
    count: info.count,
    index: info.index,
    value: info.value,
  };
}

function musicParamDetail(label) {
  const info = musicRateParamInfo();
  if (info === null) {
    return `${label}_param=?`;
  }
  return (
    `${label}_param_table=${formatHex32(info.table)} ` +
    `${label}_param_count=${info.count} ` +
    `${label}_param_index=${info.index} ` +
    `${label}_param_id0=${formatNumber(info.value)}`
  );
}

/*
 * v26 diagnostic: dump the whole CRI player parameter table
 * ({u16 id, u16 pad, float value} entries, count at block+0x2a4) so the log
 * shows which ids the game itself keeps populated. Five entries are typical;
 * the cap below only guards against a bogus count.
 */
function musicTableDump(label) {
  if (musicObject === null || !pointerMapped(musicObject)) {
    return `${label}=?`;
  }
  const table = readU32Safe(ptr(musicObject).add(RATE_PARAM_TABLE));
  if (table === null || table === 0 || !pointerMapped(ptr(table))) {
    return `${label}=?`;
  }
  const count = readU32Safe(ptr(table).add(RATE_PARAM_COUNT));
  if (count === null) {
    return `${label}=?`;
  }
  const limit = Math.min(count, 8);
  const parts = [];
  for (let index = 0; index < limit; index += 1) {
    const entry = ptr(table).add(index * 8);
    const id = readU16Safe(entry);
    const value = readFloatSafe(entry.add(4));
    parts.push(`${id === null ? "?" : id}:${formatNumber(value)}`);
  }
  return `${label}=[${parts.join(",")}]`;
}

/*
 * v27 read-only walk of the voice list FUN_01331f0e will traverse. The walk
 * is bounded and every pointer is validated before the commit is attempted,
 * so a stale or half-torn list can only produce a log line, never a wild
 * dereference inside the game.
 */
function inspectMusicVoices() {
  const result = {
    safe: false,
    reason: "music_object_unavailable",
    head: null,
    nodes: [],
    total: 0,
    truncated: false,
    commitable: 0,
  };
  if (musicObject === null || !pointerMapped(musicObject)) {
    return result;
  }
  const head = readPointerSafe(ptr(musicObject).add(MUSIC_VOICE_HEAD));
  result.head = head;
  if (head === null) {
    result.reason = "voice_head_unreadable";
    return result;
  }
  if (head.isNull()) {
    result.safe = true;
    result.reason = "empty_voice_list";
    return result;
  }

  const seen = {};
  let node = head;
  while (!node.isNull()) {
    const key = node.toString();
    if (Object.prototype.hasOwnProperty.call(seen, key)) {
      result.reason = "voice_list_cycle";
      return result;
    }
    seen[key] = true;
    if (!pointerMapped(node)) {
      result.reason = "voice_node_unmapped";
      return result;
    }
    if (result.total >= VOICE_CHAIN_MAX) {
      result.truncated = true;
      result.reason = "voice_list_too_long";
      return result;
    }
    const voice = readPointerSafe(node);
    const next = readPointerSafe(node.add(4));
    if (voice === null || next === null) {
      result.reason = "voice_node_unreadable";
      return result;
    }
    const entry = {
      node,
      voice,
      next,
      flag: null,
      inner: null,
      innerSaved: null,
      innerPitch: null,
      pitchEnable: null,
      byte1e8: null,
      byte1e9: null,
      int1ec: null,
      byte1fa: null,
      byte1fb: null,
      descFlag: null,
      descBase: null,
      valid: false,
    };
    result.nodes.push(entry);
    result.total += 1;
    if (!pointerMapped(voice)) {
      result.reason = "voice_unmapped";
      return result;
    }
    entry.flag = readU8Safe(voice.add(VOICE_SKIP_FLAG));
    entry.pitchEnable = readS32Safe(voice.add(VOICE_PITCH_ENABLE));
    entry.byte1e8 = readU8Safe(voice.add(VOICE_BYTE_1E8));
    entry.byte1e9 = readU8Safe(voice.add(VOICE_BYTE_1E9));
    entry.int1ec = readS32Safe(voice.add(VOICE_INT_1EC));
    entry.byte1fa = readU8Safe(voice.add(VOICE_BYTE_1FA));
    entry.byte1fb = readU8Safe(voice.add(VOICE_BYTE_1FB));
    entry.descFlag = readS32Safe(voice.add(VOICE_PITCH_DESC));
    entry.descBase = readFloatSafe(voice.add(VOICE_PITCH_DESC_BASE));
    const inner = readPointerSafe(voice.add(VOICE_INNER_PLAYER));
    entry.inner = inner;
    if (inner !== null && pointerMapped(inner)) {
      entry.innerSaved = readFloatSafe(inner.add(INNER_SAVED_FLOAT));
      const block = readU32Safe(inner.add(INNER_PITCH_SLOT_BLOCK));
      if (block !== null && block !== 0 && pointerMapped(ptr(block))) {
        entry.innerPitch = readFloatSafe(
          ptr(block).add(INNER_PITCH_SLOT_OFFSET),
        );
      }
      entry.valid = entry.flag !== null && entry.innerSaved !== null;
    }
    if (entry.valid && entry.flag === 0) {
      result.commitable += 1;
    }
    node = next;
  }

  result.safe = true;
  result.reason = "ok";
  return result;
}

function voiceChainDetail(label, chain) {
  if (chain === null) {
    return `${label}_voices=?`;
  }
  const shown = chain.nodes.slice(0, VOICE_CHAIN_LOG_MAX);
  const flags = shown.map((node) => (node.flag === null ? "?" : node.flag));
  const saved = shown.map((node) => formatNumber(node.innerSaved));
  const pitch = shown.map((node) => formatNumber(node.innerPitch));
  const pitchEnable = shown.map((node) =>
    node.pitchEnable === null ? "?" : node.pitchEnable,
  );
  const descriptors = shown.map(
    (node) =>
      `${node.descFlag === null ? "?" : node.descFlag}/${formatNumber(node.descBase)}`,
  );
  return (
    `${label}_voices=${chain.total} ` +
    `${label}_commitable=${chain.commitable} ` +
    `${label}_head=${pointerOrQuestion(chain.head)} ` +
    `${label}_flags=[${flags.join(",")}] ` +
    `${label}_saved=[${saved.join(",")}] ` +
    `${label}_pitch=[${pitch.join(",")}] ` +
    `${label}_piten=[${pitchEnable.join(",")}] ` +
    `${label}_desc=[${descriptors.join(",")}] ` +
    `${label}_truncated=${chain.truncated ? 1 : 0}`
  );
}

/*
 * v28: read-only view of the two inputs that gate the final pitch, plus
 * what the clamp would therefore produce. voice+0x1e4 != 1 forces 1.0,
 * and a pitch at or above DAT_01cea25c (the master pitch global) also
 * falls back to 1.0 in FUN_0134c7f5. The voice slot value is converted
 * with the same pow(2, cents/1200) the engine uses.
 */
function enginePitchProbe(chainOverride) {
  const master = readFloatSafe(moduleVa(ENGINE_PITCH_MASTER_VA));
  const unity = readFloatSafe(moduleVa(ENGINE_PITCH_UNITY_VA));
  const chain = chainOverride === undefined ? inspectMusicVoices() : chainOverride;
  const voices = [];
  if (chain !== null && chain.safe) {
    for (const entry of chain.nodes.slice(0, VOICE_CHAIN_LOG_MAX)) {
      const cents = entry.innerPitch;
      /*
       * FUN_013464e5(inner, voice+0x3c, &out, 1) rebuilds the final pitch as
       *   out = (*(int*)(voice+0x3c) == 1 ? *(float*)(voice+0x64) : 1.0)
       *         * pow(2, cents / 1200)
       * so the descriptor base at voice+0x64 only participates when the flag
       * dword at voice+0x3c equals 1.
       */
      const descBase =
        entry.descFlag === 1 && entry.descBase !== null ? entry.descBase : 1.0;
      const ratio = cents === null ? null : pitchCentsToRate(cents) * descBase;
      let predicted = null;
      if (ratio !== null) {
        predicted = unity === null ? 1.0 : unity;
        if (entry.pitchEnable === 1) {
          predicted = ratio;
          if (master !== null && master <= predicted) {
            predicted = master;
          }
          if (unity !== null && predicted <= unity) {
            predicted = unity;
          }
        }
      }
      voices.push({
        ratio,
        predicted,
        descBase,
        pitchEnable: entry.pitchEnable,
        byte1e8: entry.byte1e8,
        byte1e9: entry.byte1e9,
        int1ec: entry.int1ec,
        byte1fa: entry.byte1fa,
        byte1fb: entry.byte1fb,
      });
    }
  }
  return {
    master,
    unity,
    chain,
    voices,
  };
}

function enginePitchDetail(chainOverride) {
  const probe = enginePitchProbe(chainOverride);
  const shown = probe.voices.slice(0, VOICE_CHAIN_LOG_MAX);
  const ratios = shown.map((voice) => formatNumber(voice.ratio));
  const predicted = shown.map((voice) => formatNumber(voice.predicted));
  const flags = shown.map(
    (voice) =>
      `${voice.pitchEnable === null ? "?" : voice.pitchEnable}/` +
      `${voice.byte1e8 === null ? "?" : voice.byte1e8}/` +
      `${voice.byte1e9 === null ? "?" : voice.byte1e9}/` +
      `${voice.int1ec === null ? "?" : voice.int1ec}/` +
      `${voice.byte1fa === null ? "?" : voice.byte1fa}/` +
      `${voice.byte1fb === null ? "?" : voice.byte1fb}`,
  );
  return (
    `engine_master=${formatNumber(probe.master)} ` +
    `engine_unity=${formatNumber(probe.unity)} ` +
    `engine_slot_ratio=[${ratios.join(",")}] ` +
    `engine_predicted=[${predicted.join(",")}] ` +
    `engine_voice_raw=[${flags.join(",")}] engine_model=untrusted`
  );
}

/*
 * v29: the v28 F12 pitch-unlock experiment lived here. It wrote
 * DAT_01cea25c and voice+0x1e4; both turned out to be unsafe (the voice
 * dword was a heap pointer). F12 is now a log-only no-op.
 */

/*
 * v27: the actual commit experiment. FUN_01331f0e(musicObject) is the game's
 * own "apply this player's table to every voice" pass, which is what
 * FUN_01331730 (SetVolume) and the voice-start path rely on. It takes the
 * player lock internally, so this call is made only from the scene gate.
 */
function commitMusicPitch() {
  const result = {
    ok: false,
    reason: "skipped",
    error: null,
    ms: null,
    before: null,
    after: null,
  };
  const before = inspectMusicVoices();
  result.before = before;
  if (!before.safe) {
    result.reason = before.reason;
    return result;
  }
  if (before.total === 0) {
    result.reason = "no_voices";
    return result;
  }
  if (before.commitable === 0) {
    result.reason = "all_voices_have_skip_flag";
    return result;
  }
  const startedAtMs = Date.now();
  try {
    callPitchCommit(ptr(musicObject));
    result.ok = true;
    result.reason = "ok";
  } catch (error) {
    result.reason = "commit_error";
    result.error = String(error);
  }
  result.ms = Date.now() - startedAtMs;
  result.after = inspectMusicVoices();
  return result;
}

/*
 * v26/v27/v28: the sound write. Parameter id 3 is criAtomExPlayer_SetPitch,
 * which the game itself never calls, so nothing overwrites it. v28 passes
 * the value in CENTS (1200 * log2(rate)), which is what FUN_013464e5
 * expects when it rebuilds the ratio; v26/v27 passed a ratio, which CRI
 * read as a fraction of one cent and therefore ignored.
 *
 * The public SetPitch wrapper (FUN_01330f4c) refuses to run when the player
 * has the "audio synced time calculation" flag at +0xa7, so the table
 * setter is called directly and the flag is only reported, never cleared.
 * v27 then commits the table to the live voices (commitMusicPitch).
 */
function applyMusicPitch(rate) {
  const result = {
    ok: false,
    reason: "unavailable",
    table: null,
    syncFlag: null,
    rate,
    cents: null,
    ratioFromCents: null,
    before: null,
    after: null,
    commit: null,
    error: null,
  };
  if (musicObject === null || !pointerMapped(musicObject)) {
    result.reason = "music_object_unavailable";
    return result;
  }
  result.syncFlag = readU8Safe(ptr(musicObject).add(PLAYER_SYNC_TIME_FLAG));
  const table = readU32Safe(ptr(musicObject).add(RATE_PARAM_TABLE));
  result.table = table;
  if (table === null || table === 0 || !pointerMapped(ptr(table))) {
    result.reason = "param_table_unavailable";
    return result;
  }
  const before = paramTableLookup(table, MUSIC_PITCH_PARAM_ID);
  result.before = before === null ? null : before.value;
  const cents = rateToPitchCents(rate);
  result.cents = cents;
  result.ratioFromCents = pitchCentsToRate(cents);
  try {
    callMusicParamWrite(ptr(table), MUSIC_PITCH_PARAM_ID, cents);
    result.ok = true;
    result.reason = "ok";
  } catch (error) {
    result.reason = "write_error";
    result.error = String(error);
  }
  const after = paramTableLookup(table, MUSIC_PITCH_PARAM_ID);
  result.after = after === null ? null : after.value;
  /*
   * v27: only push the table into the live voices after a successful write.
   * No write, no commit; the call is skipped and the reason is logged.
   */
  if (result.ok) {
    result.commit = commitMusicPitch();
  }
  return result;
}

function musicPitchDetail(label, pitch) {
  if (pitch === null) {
    return `${label}_pitch=?`;
  }
  const commit = pitch.commit === null ? null : pitch.commit;
  const chain = commit === null ? null : commit.after;
  const slotRatio =
    pitch.after === null ? null : pitchCentsToRate(pitch.after);
  return (
    `${label}_pitch_ok=${pitch.ok ? 1 : 0} ` +
    `${label}_pitch_reason=${pitch.reason} ` +
    `${label}_pitch_table=${formatHex32(pitch.table)} ` +
    `${label}_pitch_sync_flag=${pitch.syncFlag === null ? "?" : pitch.syncFlag} ` +
    `${label}_pitch_rate=${formatRate(pitch.rate)} ` +
    `${label}_pitch_cents=${formatNumber(pitch.cents)} ` +
    `${label}_pitch_ratio_from_cents=${formatNumber(pitch.ratioFromCents)} ` +
    `${label}_pitch_slot_ratio=${formatNumber(slotRatio)} ` +
    `${label}_pitch_before=${formatNumber(pitch.before)} ` +
    `${label}_pitch_after=${formatNumber(pitch.after)} ` +
    `${label}_commit_ok=${commit === null ? "?" : commit.ok ? 1 : 0} ` +
    `${label}_commit_reason=${commit === null ? "not_attempted" : commit.reason} ` +
    `${label}_commit_ms=${commit === null || commit.ms === null ? "?" : commit.ms} ` +
    `${voiceChainDetail(`${label}_commit_before`, commit === null ? null : commit.before)} ` +
    `${voiceChainDetail(`${label}_commit_after`, chain)} ` +
    `${enginePitchDetail(chain === null ? undefined : chain)}` +
    (pitch.error === null ? "" : ` ${label}_pitch_error=${pitch.error}`)
  );
}

/*
 * v25: observation only. v24 proved that writing this manager rate changes
 * output gain instead of playback speed, so no sound-manager field is
 * written here. Read the manager rate, the sound tree and the music
 * parameter table once per key press so the next audio experiment starts
 * from measured values.
 */
function observeMusicRate(rate, context) {
  const probe = soundProbe();
  if (!probe.ok || probe.manager === null || !pointerMapped(probe.manager)) {
    return {
      ok: false,
      reason: "manager_unavailable",
      probe,
      readback: null,
      requested: rate,
      context,
    };
  }
  return {
    ok: true,
    reason: "observe_only",
    probe,
    readback: readFloatSafe(ptr(probe.manager).add(SOUND_PROBE.rate)),
    requested: rate,
    context,
  };
}

function musicObservationDetail(music) {
  return (
    `music_write=pitch_id_${MUSIC_PITCH_PARAM_ID} music_observe_ok=${music.ok ? 1 : 0} ` +
    `music_reason=${music.reason} ` +
    `music_requested=${formatRate(music.requested)} ` +
    `music_manager=${pointerOrQuestion(music.probe.manager)} ` +
    `music_manager_rate=${formatNumber(music.readback)} ` +
    `music_nodes=${music.probe.nodes.length}`
  );
}

/* Throttled failure log; a missing manager must not spam one line per frame. */
function logRateFailure(reason, detail) {
  counters.rateWriteFailures += 1;
  const now = Date.now();
  if (now - lastRateFailLogMs < 5000) {
    return;
  }
  lastRateFailLogMs = now;
  appendLog(
    "rate_apply_failed",
    `reason=${reason} ${detail} ${countersDetail()}`,
  );
}

/*
 * v31: keep the on-screen chart flow constant across training rates.
 *
 * owner+0x354 is the player's visual note speed; note placement multiplies
 * the chart-time distance by it, so visible speed is proportional to
 * rate * noteSpeed. Writing original/rate cancels the rate on screen while
 * arrival time still follows the chart clock. The original value is read
 * once per owner object and is the only base ever used, so repeated rate
 * changes cannot compound. Nothing here writes the timeline (+0x3a8) or
 * any judgment field.
 *
 * A plausibility window keeps a wrong object from ever being used as a
 * base: v30 read 9.08e+29 from the gate object, which is a pointer bit
 * pattern, not a note speed.
 */
const NOTE_SPEED_MIN = 0.001;
const NOTE_SPEED_MAX = 1000;

function noteSpeedTolerance(value) {
  return Math.max(1e-5, Math.abs(value) * 1e-4);
}

function noteSpeedPlausible(value) {
  return (
    value !== null &&
    Number.isFinite(value) &&
    value >= NOTE_SPEED_MIN &&
    value <= NOTE_SPEED_MAX
  );
}

function applyNoteFlow(rate, gateObject) {
  const detail = {
    ok: false,
    reason: "no_note_scene",
    gate: gateObject === undefined ? null : gateObject,
    scene: null,
    base: noteSpeedSaved === null ? null : noteSpeedSaved.original,
    before: null,
    effective: null,
    after: null,
  };
  const noteScene = resolveNoteScene();
  detail.scene = noteScene;
  if (noteScene === null) {
    /*
     * No live owner means the chart scene is gone. Never fall back to the
     * gate object: v30 proved its +0x354 is unrelated heap data.
     */
    detail.reason = "note_scene_unavailable";
    return detail;
  }

  if (
    noteSpeedSaved === null ||
    !samePointer(noteSpeedSaved.object, noteScene)
  ) {
    const seen = readFloatSafe(noteScene.add(SCENE_NOTE_SPEED));
    if (!noteSpeedPlausible(seen)) {
      noteSpeedSaved = null;
      detail.reason = "note_speed_implausible";
      detail.before = seen;
      appendLog(
        "note_speed_rejected",
        `object=${pointerOrQuestion(noteScene)} ` +
          `note_speed_raw=${formatNumber(seen)} ` +
          `rate=${formatRate(rate)} reason=implausible ` +
          `${countersDetail()}`,
      );
      return detail;
    }
    let original = seen;
    let recovered = false;
    const orphan = noteSpeedOrphan;
    if (
      orphan !== null &&
      samePointer(orphan.object, noteScene) &&
      Math.abs(seen - orphan.written) <= noteSpeedTolerance(orphan.written)
    ) {
      /*
       * The run-end restore was skipped and the owner still holds our
       * compensation; take the original from the orphan, not from memory.
       */
      original = orphan.original;
      recovered = true;
      appendLog(
        "note_speed_recovered",
        `object=${pointerOrQuestion(noteScene)} ` +
          `note_speed_seen=${formatNumber(seen)} ` +
          `note_speed_original=${formatNumber(original)} ` +
          `rate=${formatRate(rate)} ${countersDetail()}`,
      );
    }
    noteSpeedOrphan = null;
    noteSpeedSaved = { object: noteScene, original, written: seen };
    appendLog(
      "note_speed_learned",
      `object=${pointerOrQuestion(noteScene)} ` +
        `note_speed_original=${formatNumber(original)} ` +
        `note_speed_seen=${formatNumber(seen)} ` +
        `recovered=${recovered ? 1 : 0} ` +
        `rate=${formatRate(rate)} ${countersDetail()}`,
    );
  }

  detail.base = noteSpeedSaved.original;
  detail.before = readFloatSafe(noteScene.add(SCENE_NOTE_SPEED));
  const effective =
    rate === 1.0 ? noteSpeedSaved.original : noteSpeedSaved.original / rate;
  detail.effective = effective;
  try {
    noteScene.add(SCENE_NOTE_SPEED).writeFloat(effective);
  } catch (error) {
    detail.reason = `write_error:${String(error)}`;
    detail.after = readFloatSafe(noteScene.add(SCENE_NOTE_SPEED));
    return detail;
  }
  detail.after = readFloatSafe(noteScene.add(SCENE_NOTE_SPEED));
  if (
    detail.after === null ||
    Math.abs(detail.after - effective) > noteSpeedTolerance(effective)
  ) {
    detail.reason = "note_speed_verify_failed";
    return detail;
  }
  noteSpeedSaved.written = detail.after;
  detail.ok = true;
  detail.reason = "ok";
  return detail;
}

/*
 * Writes the rate into ViewTimingManager only. The sound manager is observed
 * read-only. Runs on the game thread from the scene gate, immediately before
 * the frame is forwarded, so the new scale applies to the same frame's
 * content clock.
 */
function applyRateOnThread(reason, sceneObject) {
  /*
   * Any non-default rate counts as using the training tools, so the run's
   * score is void even if the user only changed the speed.
   */
  if (targetRate !== 1.0) {
    runTrainingUsed = true;
    runTrainingArmed = true;
  }
  const manager = resolveViewTiming();
  if (manager === null) {
    logRateFailure(
      "view_timing_unavailable",
      `rate_target=${formatRate(targetRate)} ` +
        `global=${pointerOrQuestion(readPointerSafe(moduleVa(VIEW_TIMING_GLOBAL_VA)))} ` +
        `${gateDetail(Date.now())}`,
    );
    rateDirty = true;
    return false;
  }

  if (viewTimingSaved === null || !samePointer(viewTimingSaved.object, manager)) {
    const learned = readViewTiming(manager);
    if (learned === null) {
      logRateFailure(
        "view_timing_unreadable",
        `object=${pointerOrQuestion(manager)} rate_target=${formatRate(targetRate)}`,
      );
      rateDirty = true;
      return false;
    }
    viewTimingSaved = {
      object: manager,
      enabled: learned.enabled,
      fixedStep: learned.fixedStep,
      c: learned.c,
      f10: learned.f10,
      f14: learned.f14,
    };
    appendLog(
      "view_timing_learned",
      `object=${pointerOrQuestion(manager)} ` +
        `${viewTimingDetail(learned)} ${countersDetail()}`,
    );
    if (learned.fixedStep !== 0) {
      appendLog(
        "view_timing_warning",
        `reason=fixed_step_bit_set object=${pointerOrQuestion(manager)} ` +
          `vt_fixed=${learned.fixedStep}`,
      );
    }
  }

  const saved = viewTimingSaved;
  if (saved.enabled === null || saved.c === null || saved.f10 === null) {
    logRateFailure(
      "view_timing_incomplete",
      `object=${pointerOrQuestion(manager)} rate_target=${formatRate(targetRate)}`,
    );
    rateDirty = true;
    return false;
  }

  let viewWritten = false;
  try {
    if (targetRate === 1.0) {
      ptr(manager).add(0x04).writeU8(saved.enabled);
      ptr(manager).add(0x0c).writeFloat(saved.c);
      ptr(manager).add(0x10).writeFloat(saved.f10);
    } else {
      ptr(manager).add(0x04).writeU8(1);
      ptr(manager).add(0x0c).writeFloat(targetRate);
      ptr(manager).add(0x10).writeFloat(1.0);
    }
    viewWritten = true;
  } catch (error) {
    logRateFailure(
      "view_timing_write_error",
      `object=${pointerOrQuestion(manager)} ` +
        `rate_target=${formatRate(targetRate)} error=${String(error)}`,
    );
  }

  const after = readViewTiming(manager);
  /*
   * v26: the chart clock and the music stream must share one rate, so the
   * same target value goes into CRI parameter id 3 (pitch / varispeed).
   * This runs on the game thread and only when the user changes rate.
   */
  const pitch = viewWritten ? applyMusicPitch(targetRate) : null;
  if (pitch !== null && pitch.ok) {
    pitchRateWritten = targetRate;
  }
  const musicParamBefore = musicParamDetail("music_before");
  const music = observeMusicRate(targetRate, "rate_apply");
  const musicParamAfter = musicParamDetail("music_after");
  /*
   * v30: same frame, same thread. The note speed write is independent of
   * the ViewTiming write, so a failure here still leaves the rate applied
   * and is reported in the same rate_applied record.
   */
  const noteFlow = applyNoteFlow(targetRate, sceneObject);
  appliedRate = targetRate;
  rateDirty = false;
  counters.rateApplies += 1;
  appendLog(
    "rate_applied",
    `reason=${reason} rate=${formatRate(targetRate)} ` +
      `view_written=${viewWritten} object=${pointerOrQuestion(manager)} ` +
      `orig=[enabled=${saved.enabled} c=${formatNumber(saved.c)} ` +
      `f10=${formatNumber(saved.f10)} f14=${formatNumber(saved.f14)} ` +
      `fixed=${saved.fixedStep}] ` +
      `after=[${viewTimingDetail(after)}] ` +
      `${musicPitchDetail("music", pitch)} ` +
      `${musicObservationDetail(music)} ` +
      `${musicParamBefore} ${musicParamAfter} ` +
      `note_scene=${pointerOrQuestion(noteFlow.scene)} ` +
      `note_scene_same_as_gate=${
        noteFlow.scene !== null && samePointer(noteFlow.scene, sceneObject)
          ? 1
          : 0
      } ` +
      `note_speed_gate=${
        sceneObject === null ||
        sceneObject === undefined ||
        !pointerMapped(sceneObject)
          ? "?"
          : formatNumber(readFloatSafe(ptr(sceneObject).add(SCENE_NOTE_SPEED)))
      } ` +
      `note_speed_base=${formatNumber(noteFlow.base)} ` +
      `note_speed_before=${formatNumber(noteFlow.before)} ` +
      `note_speed_effective=${formatNumber(noteFlow.effective)} ` +
      `note_speed_after=${formatNumber(noteFlow.after)} ` +
      `note_speed_reason=${noteFlow.reason} note_flow=constant ` +
      `${musicTableDump("music_entries")} ` +
      `${countersDetail()} ${foregroundDetail()}`,
  );
  return viewWritten;
}

/*
 * Called at run end and session stop. Restores the original ViewTiming fields.
 * The sound manager is not restored because v25 never writes it.
 */
function restoreRateOnThread(reason) {
  const manager = resolveViewTiming();
  const saved = viewTimingSaved;
  let viewRestored = false;
  let viewReason = "no_saved_state";
  if (saved !== null && manager !== null && samePointer(saved.object, manager)) {
    try {
      ptr(manager).add(0x04).writeU8(saved.enabled);
      ptr(manager).add(0x0c).writeFloat(saved.c);
      ptr(manager).add(0x10).writeFloat(saved.f10);
      viewRestored = true;
      viewReason = "ok";
    } catch (error) {
      viewReason = `write_error:${String(error)}`;
    }
  } else if (saved !== null) {
    viewReason = "instance_changed_or_unmapped";
  }
  const music = observeMusicRate(1.0, "rate_restore");
  const hadEffect = appliedRate !== 1.0;
  /*
   * v26: undo the pitch write so a finished or stopped run can never leave
   * the music engine resampling. The restore only happens if this session
   * actually wrote a pitch.
   */
  let pitchRestored = null;
  if (pitchRateWritten !== null) {
    pitchRestored = applyMusicPitch(1.0);
    pitchRateWritten = null;
  }
  /*
   * v31: undo the note speed compensation on the owner *(0x01cb96cc).
   * The write only happens while that owner is still the one saved and
   * still holds the value this session put there; if the game replaced the
   * scene, or another writer changed the field, there is nothing of ours
   * left to undo. A skipped restore is remembered as an orphan so the next
   * rate change recovers the true base instead of compounding it.
   */
  let noteRestored = false;
  let noteReason = "no_saved_state";
  let noteOriginal = null;
  let noteAfter = null;
  let noteSceneNow = null;
  const noteSaved = noteSpeedSaved;
  if (noteSaved !== null) {
    noteOriginal = noteSaved.original;
    noteSceneNow = resolveNoteScene();
    const near = (value, target) =>
      value !== null && Math.abs(value - target) <= noteSpeedTolerance(target);
    if (noteSceneNow === null) {
      noteReason = "note_scene_gone";
    } else if (!samePointer(noteSceneNow, noteSaved.object)) {
      /* A new scene object was initialised from the player profile. */
      noteReason = "scene_changed";
    } else {
      const seen = readFloatSafe(noteSceneNow.add(SCENE_NOTE_SPEED));
      if (near(seen, noteSaved.original)) {
        noteReason = "already_original";
        noteRestored = true;
      } else if (!near(seen, noteSaved.written)) {
        /*
         * The field no longer holds our value, so writing now would
         * clobber a change the game made itself.
         */
        noteReason = "value_changed";
      } else {
        try {
          noteSceneNow.add(SCENE_NOTE_SPEED).writeFloat(noteOriginal);
          noteRestored = true;
          noteReason = "ok";
        } catch (error) {
          noteReason = `write_error:${String(error)}`;
        }
      }
    }
    noteAfter =
      noteSceneNow === null
        ? null
        : readFloatSafe(noteSceneNow.add(SCENE_NOTE_SPEED));
    if (!noteRestored) {
      noteSpeedOrphan = { ...noteSaved };
    }
    noteSpeedSaved = null;
  }
  viewTimingSaved = null;
  appliedRate = 1.0;
  /*
   * v43: hard reset.  The target used to survive the run end so a "2"
   * restart kept the training speed, which also leaked the next track into
   * 0.80x without the panel being opened again (run_started showed
   * rate_target=0.80 right after the previous track).  Training speed is
   * per-attempt now: the chart is always handed back to the game at 1.00x,
   * and a restart or a new track starts at 1.00x.
   */
  if (targetRate !== 1.0) {
    appendLog(
      "rate_hard_reset",
      `reason=${reason} previous=${formatRate(targetRate)} ` +
        `applied=${formatRate(appliedRate)} next=1.00`,
    );
  }
  targetRate = 1.0;
  rateDirty = false;
  lastRateApplyAttemptMs = 0;
  if (hadEffect || saved !== null || noteSaved !== null) {
    counters.rateRestores += 1;
    appendLog(
      "rate_restored",
      `reason=${reason} view_restored=${viewRestored} view_reason=${viewReason} ` +
        `object=${pointerOrQuestion(manager)} ` +
        `${musicPitchDetail("restore", pitchRestored)} ` +
        `${musicObservationDetail(music)} ` +
        `${musicParamDetail("music_after")} ` +
        `note_speed_restored=${noteRestored ? 1 : 0} ` +
        `note_scene=${pointerOrQuestion(noteSceneNow)} ` +
        `note_speed_original=${formatNumber(noteOriginal)} ` +
        `note_speed_after=${formatNumber(noteAfter)} ` +
        `note_speed_reason=${noteReason} ` +
        `note_speed_orphan=${noteSpeedOrphan === null ? 0 : 1} ` +
        `${musicTableDump("music_entries")} ` +
        `${countersDetail()}`,
    );
  }
  return viewRestored;
}

function setTargetRate(value, reason) {
  const rounded = Math.round(value * 20) / 20;
  const clamped = Math.max(RATE_MIN, Math.min(RATE_MAX, rounded));
  if (Math.abs(clamped - targetRate) < 0.001) {
    if (rounded !== clamped) {
      appendLog(
        "rate_target",
        `rate=${formatRate(targetRate)} reason=${reason} limit_reached=true`,
      );
    }
    return;
  }
  targetRate = clamped;
  rateDirty = true;
  appendLog(
    "rate_target",
    `rate=${formatRate(targetRate)} reason=${reason} ` +
      `deferred=${!runActive || pauseActive} ` +
      `run_active=${runActive} pause_active=${pauseActive} ` +
      `${rateDetail()} ${countersDetail()} ${foregroundDetail()}`,
  );
}

/*
 * DAT_01CA0E58 is an 8-byte wrapper, not the manager:
 * FUN_0055A110 releases it with a literal size of 8
 * (thunk_FUN_00e3b8aa(iVar2, 8)), while the manager owns the +0x1e4 list and
 * the +0x1f4 rate. Consumers load ECX from the global before calling a thunk,
 * so the candidate is *(void**)(wrapper + 4). It is accepted only when its
 * first dword equals the sound vtable 0x019A5D78.
 */
function readSoundEntry(entry) {
  const ebx = readPointerSafe(ptr(entry).add(0x18));
  if (ebx === null || !pointerMapped(ebx)) {
    return { ebx, playback: null, rateScale: null, forceFlag: null };
  }
  return {
    ebx,
    playback: readPointerSafe(ptr(ebx).add(SOUND_PROBE.entryPlayback)),
    rateScale: readFloatSafe(ptr(ebx).add(SOUND_PROBE.entryRateScale)),
    forceFlag: readU8Safe(ptr(ebx).add(SOUND_PROBE.entryForceFlag)),
  };
}

function readSoundNode(address) {
  const base = ptr(address);
  const raw = [];
  for (let index = 0; index < 10; index += 1) {
    raw.push(readU32Safe(base.add(SOUND_NODE.snapshot + index * 4)));
  }
  return {
    address: hex(address),
    color: readU8Safe(base.add(SOUND_NODE.color)),
    left: readPointerSafe(base.add(SOUND_NODE.left)),
    parent: readPointerSafe(base.add(SOUND_NODE.parent)),
    right: readPointerSafe(base.add(SOUND_NODE.right)),
    playback: readU32Safe(base.add(SOUND_NODE.playback)),
    handle: readU32Safe(base.add(SOUND_NODE.handle)),
    raw,
    status: readU8Safe(base.add(SOUND_NODE.status)),
    rate: readFloatSafe(base.add(SOUND_NODE.rate)),
    force: readU8Safe(base.add(SOUND_NODE.force)),
    refresh: readU8Safe(base.add(SOUND_NODE.refresh)),
    cachedHandle: readU32Safe(base.add(SOUND_NODE.cachedHandle)),
  };
}

/*
 * Walk the playback tree in map order.
 *
 * The game's own loop starts at head->left (the root) and stops when the
 * successor equals the head sentinel, so the head is the only terminator
 * that matters. A child pointer is accepted only when it is mapped, is not
 * the head, is not already visited, and its +0x04 parent points back at the
 * current node. That parent check rejects sentinel slots and stray pointers
 * without trusting the +0x0d color byte, which is not a validity flag.
 */
function collectSoundNodes(head) {
  const nodes = [];
  if (head === null || !pointerMapped(head)) {
    return nodes;
  }
  const root = readPointerSafe(ptr(head).add(SOUND_NODE.left));
  if (
    root === null ||
    root.isNull() ||
    samePointer(root, head) ||
    !pointerMapped(root)
  ) {
    return nodes;
  }
  const seen = {};
  const out = nodes;
  const visit = (address, depth) => {
    if (out.length >= SOUND_TREE_MAX_NODES || depth > SOUND_TREE_MAX_DEPTH) {
      return;
    }
    const key = hex(address);
    if (seen[key] === true) {
      return;
    }
    seen[key] = true;
    const node = readSoundNode(address);
    const childLinked = (child) => {
      if (
        child === null ||
        child.isNull() ||
        samePointer(child, head) ||
        !pointerMapped(child)
      ) {
        return false;
      }
      const parent = readPointerSafe(ptr(child).add(SOUND_NODE.parent));
      return parent !== null && samePointer(parent, address);
    };
    if (childLinked(node.left)) {
      visit(node.left, depth + 1);
    }
    if (out.length < SOUND_TREE_MAX_NODES) {
      out.push(node);
    }
    if (childLinked(node.right)) {
      visit(node.right, depth + 1);
    }
  };
  visit(root, 0);
  return out;
}

function soundProbe() {
  const result = {
    ok: false,
    owner: null,
    ownerVtable: null,
    ownerChild: null,
    manager: null,
    vtable: null,
    managerSwitches: soundManagerSwitches,
    legacyWrapper: null,
    legacyW4: null,
    managerPlus4: null,
    managerPlus4F: null,
    refresh: null,
    alternate: null,
    rate: null,
    latch: null,
    head: null,
    entry: null,
    nodes: [],
  };
  /*
   * Legacy comparison only: DAT_01CA0E58 + 4 is not the Adx2Driver. Keep
   * reading it so the log still shows the rejected candidate next to the
   * real chain resolved through the SoundManager singleton.
   */
  const wrapper = readPointerSafe(moduleVa(SOUND_PROBE.legacyWrapperVa));
  result.legacyWrapper = wrapper;
  if (wrapper !== null && pointerMapped(wrapper)) {
    result.legacyW4 = readU32Safe(ptr(wrapper).add(4));
  }
  const owner = readPointerSafe(moduleVa(SOUND_PROBE.ownerGlobalVa));
  result.owner = owner;
  if (owner === null || !pointerMapped(owner)) {
    return result;
  }
  result.ownerVtable = readU32Safe(ptr(owner));
  result.ownerChild = readPointerSafe(ptr(owner).add(8));
  const manager = readPointerSafe(ptr(owner).add(SOUND_PROBE.ownerDriver));
  result.manager = manager;
  if (manager === null || !pointerMapped(manager)) {
    return result;
  }
  result.vtable = readU32Safe(ptr(manager));
  result.ok = result.vtable === SOUND_PROBE.managerVtable;
  if (lastSoundManager === null) {
    lastSoundManager = manager;
  }
  else if (lastSoundManager !== manager) {
    soundManagerSwitches += 1;
    lastSoundManager = manager;
    result.managerSwitches = soundManagerSwitches;
  }
  result.refresh = readU8Safe(ptr(manager).add(SOUND_PROBE.refreshFlag));
  result.alternate = readU8Safe(ptr(manager).add(SOUND_PROBE.alternateFlag));
  result.rate = readFloatSafe(ptr(manager).add(SOUND_PROBE.rate));
  result.latch = readFloatSafe(ptr(manager).add(SOUND_PROBE.latch));
  result.managerPlus4 = readU32Safe(ptr(manager).add(4));
  result.managerPlus4F = readFloatSafe(ptr(manager).add(4));
  const head = readPointerSafe(ptr(manager).add(SOUND_PROBE.chainHead));
  result.head = head;
  if (head !== null && pointerMapped(head)) {
    result.entry = readSoundEntry(head);
    result.nodes = collectSoundNodes(head);
  }
  return result;
}

function soundProbeDetail() {
  const probe = soundProbe();
  const entry = probe.entry;
  return (
    `sound_owner=${pointerOrQuestion(probe.owner)} ` +
    `sound_owner_vt=${formatHex32(probe.ownerVtable)} ` +
    `sound_owner_child=${pointerOrQuestion(probe.ownerChild)} ` +
    `sound_mgr=${pointerOrQuestion(probe.manager)} ` +
    `sound_mgr_vt=${formatHex32(probe.vtable)} ` +
    `sound_mgr_ok=${probe.ok ? 1 : 0} ` +
    `sound_mgr_switches=${probe.managerSwitches} ` +
    `sound_legacy_wrapper=${pointerOrQuestion(probe.legacyWrapper)} ` +
    `sound_legacy_w4=${formatHex32(probe.legacyW4)} ` +
    `sound_refresh=${probe.refresh === null ? "?" : probe.refresh} ` +
    `sound_altflag=${probe.alternate === null ? "?" : probe.alternate} ` +
    `sound_rate=${formatNumber(probe.rate)} ` +
    `sound_f1f8=${formatNumber(probe.latch)} ` +
    `sound_m4=${formatHex32(probe.managerPlus4)} ` +
    `sound_m4f=${formatNumber(probe.managerPlus4F)} ` +
    `sound_head=${pointerOrQuestion(probe.head)} ` +
    `sound_nodes=${probe.nodes.length} ` +
    `sound_entry_ebx=${pointerOrQuestion(entry === null ? null : entry.ebx)} ` +
    `sound_entry_pb=${pointerOrQuestion(entry === null ? null : entry.playback)} ` +
    `sound_entry_rate=${formatNumber(entry === null ? null : entry.rateScale)} ` +
    `sound_entry_force=${
      entry === null || entry.forceFlag === null ? "?" : entry.forceFlag
    }`
  );
}

function soundNodeDetail(node) {
  if (node === null) {
    return "node=none";
  }
  return (
    `node=${node.address} ` +
    `node_color=${node.color === null ? "?" : node.color} ` +
    `playback=${formatHex32(node.playback)} ` +
    `handle=${node.handle === null ? "?" : node.handle} ` +
    `status=${node.status === null ? "?" : node.status} ` +
    `node_rate=${formatNumber(node.rate)} ` +
    `force=${node.force === null ? "?" : node.force} ` +
    `refresh=${node.refresh === null ? "?" : node.refresh} ` +
    `cached_handle=${node.cachedHandle === null ? "?" : node.cachedHandle} ` +
    `snapshot0=${formatHex32(node.raw[0])}`
  );
}

function soundTreeDetail(probe) {
  if (probe.nodes.length === 0) {
    return "sound_tree=none";
  }
  return probe.nodes
    .map((node, index) => `sound_node_${index}[${soundNodeDetail(node)}]`)
    .join(" ");
}

/* ---------------------------------------------------------------- *
 * v24 audio rate measurement (inherited from v23)
 *
 * The player snapshot written by FUN_0132c894 is the only source that
 * describes the stream actually feeding the mixer:
 *   out[0] = player+0x138      out[1] = player+0x140
 *   out[2..3] = int64 player+0x144
 *   out[8] = player+0x13c
 * (see FUN_0131e47f in music-player-status-131e47f.log).
 *
 * Position candidates are logged side by side because the exact unit is
 * still unconfirmed: pos_a = u32(out[1]) + s32(out[2])*2^32,
 * pos_b = int64(out[2..3]). The sample rate is either out[8] or out[0];
 * both are logged with their own derived real-time factor.
 * ---------------------------------------------------------------- */

const audioRate = {
  lastSampleAtMs: 0,
  samples: 0,
  byHandle: {},
};

function resetAudioRate() {
  audioRate.lastSampleAtMs = 0;
  audioRate.samples = 0;
  audioRate.byHandle = {};
}

function signed32(value) {
  return value >= 0x80000000 ? value - 0x100000000 : value;
}

function snapshotDwords() {
  const values = [];
  for (let index = 0; index < 10; index += 1) {
    values.push(readU32Safe(ptr(audioSnapshotOut).add(index * 4)));
  }
  return values;
}

function formatDuration(value) {
  return value === null || value === undefined || !Number.isFinite(value)
    ? "?"
    : Number(value).toFixed(6);
}

/*
 * Cross-link a sound node with the scene's music object. The scene keeps
 * the playback block at +0xb4 and the handle id at +0xbc, so a node whose
 * playback equals +0xb4 or whose handle equals +0xbc is the music stream.
 * This is the only reliable way to separate it from sound effects in the
 * same manager tree; the values are log-only.
 */
function musicNodeLink(node) {
  if (musicObject === null || !pointerMapped(musicObject)) {
    return (
      "music_object=? music_play_block=? music_handle=? " +
      "music_link=unknown"
    );
  }
  const playBlock = readPointerSafe(ptr(musicObject).add(0x0b4));
  const handleId = readU32Safe(ptr(musicObject).add(0x0bc));
  const playBlockU32 =
    playBlock === null || !pointerMapped(playBlock)
      ? null
      : playBlock.toUInt32();
  const byPlayback =
    playBlockU32 !== null && node.playback === playBlockU32;
  const byHandle =
    handleId !== null &&
    handleId !== 0 &&
    handleId !== 0xffffffff &&
    node.handle === handleId;
  const link =
    byPlayback && byHandle
      ? "both"
      : byPlayback
        ? "playback"
        : byHandle
          ? "handle"
          : "none";
  return (
    `music_object=${pointerOrQuestion(musicObject)} ` +
    `music_play_block=${formatHex32(playBlockU32)} ` +
    `music_handle=${handleId === null ? "?" : handleId} ` +
    `music_link=${link}`
  );
}

/*
 * Sample one player and return the log body. All values are read-only:
 * the handle comes from node+0x28, the output buffer is our own 0x28-byte
 * allocation, and nothing here feeds pause/resume or rate writes.
 */
function sampleAudioRateNode(node, now) {
  const handle = node.handle;
  const prefix =
    `node=${node.address} playback=${formatHex32(node.playback)} ` +
    `handle=${handle === null ? "?" : handle} ` +
    `node_status=${node.status === null ? "?" : node.status} ` +
    `node_rate=${formatNumber(node.rate)} ` +
    `node_force=${node.force === null ? "?" : node.force} ` +
    `node_refresh=${node.refresh === null ? "?" : node.refresh} ` +
    `node_cached_handle=${node.cachedHandle === null ? "?" : node.cachedHandle}`;
  if (handle === null || handle === 0 || handle === 0xffffffff) {
    counters.audioRateLookupFailures += 1;
    return `${prefix} lookup_failed=1 reason=handle_invalid`;
  }
  try {
    for (let index = 0; index < 10; index += 1) {
      ptr(audioSnapshotOut).add(index * 4).writeU32(0);
    }
    callAudioSnapshot(handle, audioSnapshotOut);
  } catch (error) {
    counters.audioRateCallFailures += 1;
    return `${prefix} lookup_failed=1 reason=call_error error=${String(error)}`;
  }
  const raw = snapshotDwords();
  if (raw.some((value) => value === null)) {
    counters.audioRateLookupFailures += 1;
    return `${prefix} lookup_failed=1 reason=buffer_unreadable`;
  }
  if (raw[0] === 0 && raw[1] === 0 && raw[8] === 0 && raw[2] === 0) {
    counters.audioRateLookupFailures += 1;
    return `${prefix} lookup_failed=1 reason=snapshot_zero raw0=0 raw1=0 raw2=0 raw8=0`;
  }
  counters.audioRateSamples += 1;
  const posA = (raw[1] + signed32(raw[2]) * 4294967296);
  const posB = (signed32(raw[2]) + signed32(raw[3]) * 4294967296);
  const posC = raw[1];
  const rawText = raw.map((value, index) => `raw${index}=${value}`).join(" ");
  const key = String(handle);
  const prev = audioRate.byHandle[key] || null;
  audioRate.byHandle[key] = {
    wallMs: now,
    scene: readSceneClock(),
    posA,
    posB,
    posC,
  };
  let rateText =
    "scene_rate=? audio_rate_a=? audio_rate_b=? sync_ratio_a=? sync_ratio_b=? " +
    "audio_rate_c=? sync_ratio_c=? wall_delta_ms=? pos_delta_a=? pos_delta_b=?";
  if (
    prev !== null &&
    now > prev.wallMs &&
    now - prev.wallMs <= 3000
  ) {
    const wallS = (now - prev.wallMs) / 1000;
    const currentScene = audioRate.byHandle[key].scene;
    const sceneRate =
      currentScene === null || prev.scene === null
        ? null
        : (currentScene - prev.scene) / wallS;
    const deltaA = posA - prev.posA;
    const deltaB = posB - prev.posB;
    const deltaC = posC - prev.posC;
    const sampleRateA = raw[8];
    const sampleRateB = raw[0];
    /* Unit guesses: A/B as milliseconds per second, C as plain u32. */
    const audioRateA = deltaA / wallS / 1000;
    const audioRateB = deltaB / wallS / 1000;
    const syncA = audioRateA === 0 ? null : sceneRate / audioRateA;
    const syncB = audioRateB === 0 ? null : sceneRate / audioRateB;
    /* Sample-count guess: position in samples / sample rate. */
    const audioRateC =
      sampleRateA > 0 ? deltaA / wallS / sampleRateA : null;
    const syncC = audioRateC === null || audioRateC === 0
      ? null
      : sceneRate / audioRateC;
    void deltaC;
    rateText =
      `scene_rate=${formatDuration(sceneRate)} ` +
      `audio_rate_a=${formatDuration(audioRateA)} ` +
      `audio_rate_b=${formatDuration(audioRateB)} ` +
      `sync_ratio_a=${formatDuration(syncA)} ` +
      `sync_ratio_b=${formatDuration(syncB)} ` +
      `audio_rate_c=${formatDuration(audioRateC)} ` +
      `sync_ratio_c=${formatDuration(syncC)} ` +
      `wall_delta_ms=${formatDuration(now - prev.wallMs)} ` +
      `pos_delta_a=${formatDuration(deltaA)} ` +
      `pos_delta_b=${formatDuration(deltaB)} ` +
      `sample_rate_a=${sampleRateA} sample_rate_b=${sampleRateB}`;
  }
  return (
    `${prefix} lookup_failed=0 ${rawText} ` +
    `sample_position_a=${formatDuration(posA)} ` +
    `sample_position_b=${formatDuration(posB)} ` +
    `sample_position_c=${posC} ` +
    `${rateText} ${musicNodeLink(node)}`
  );
}

function sampleAudioRate(now) {
  audioRate.lastSampleAtMs = now;
  const probe = soundProbe();
  if (!probe.ok) {
    counters.audioRateLookupFailures += 1;
    appendLog(
      "audio_rate_sample",
      `lookup_failed=1 reason=manager_unavailable ` +
        `manager=${pointerOrQuestion(probe.manager)} ` +
        `manager_vt=${formatHex32(probe.vtable)} ${countersDetail()}`,
    );
    return;
  }
  const candidates = probe.nodes.filter(
    (node) =>
      node.status === 2 &&
      node.handle !== null &&
      node.handle !== 0 &&
      node.handle !== 0xffffffff,
  );
  if (candidates.length === 0) {
    counters.audioRateLookupFailures += 1;
    appendLog(
      "audio_rate_sample",
      `lookup_failed=1 reason=no_playing_node nodes=${probe.nodes.length} ` +
        `${soundTreeDetail(probe)} ` +
        `manager_rate=${formatNumber(probe.rate)} ` +
        `${voiceChainDetail("music_live", inspectMusicVoices())} ` +
        `${enginePitchDetail()} ` +
        `rate_target=${formatRate(targetRate)} ${countersDetail()}`,
    );
    return;
  }
  for (const node of candidates.slice(0, AUDIO_RATE_MAX_NODES)) {
    appendLog(
      "audio_rate_sample",
      `${sampleAudioRateNode(node, now)} ` +
        `scene_300=${formatNumber(readSceneClock())} ` +
        `manager_rate=${formatNumber(probe.rate)} ` +
        `manager_refresh=${probe.refresh === null ? "?" : probe.refresh} ` +
        `manager_altflag=${probe.alternate === null ? "?" : probe.alternate} ` +
        `rate_target=${formatRate(targetRate)} ` +
        `rate_applied=${formatRate(appliedRate)} ` +
        `rate_dirty=${rateDirty} ` +
        `${voiceChainDetail("music_live", inspectMusicVoices())} ` +
        `${enginePitchDetail()} ` +
        `${rateChainDetail()} ${countersDetail()}`,
    );
  }
}

function readTimelineFields(object) {
  if (object === null) {
    return null;
  }
  try {
    const base = ptr(object);
    return {
      t134: base.add(0x134).readFloat(),
      t138: base.add(0x138).readFloat(),
      t13c: base.add(0x13c).readFloat(),
      t140: base.add(0x140).readFloat(),
      t144: base.add(0x144).readFloat(),
      flag5f8: base.add(0x5f8).readU8(),
      f57c: base.add(0x57c).readS32(),
    };
  } catch (_) {
    return null;
  }
}

function timelineDetail(fields) {
  if (fields === null) {
    return "timeline=unreadable";
  }
  return (
    `t134=${formatNumber(fields.t134)} ` +
    `t138=${formatNumber(fields.t138)} ` +
    `t13c=${formatNumber(fields.t13c)} ` +
    `t140=${formatNumber(fields.t140)} ` +
    `t144=${formatNumber(fields.t144)} ` +
    `f5f8=${fields.flag5f8} ` +
    `f57c=${fields.f57c}`
  );
}

function readStopwatch(object) {
  if (object === null) {
    return null;
  }
  try {
    const stopwatch = ptr(object).add(0xac);
    return {
      pointer: stopwatch,
      base: stopwatch.add(0x0c).readU32(),
      accumulated: stopwatch.add(0x10).readU32(),
      stopped: stopwatch.add(0x14).readU8(),
    };
  } catch (_) {
    return null;
  }
}

function stopwatchDetail(stopwatch) {
  if (stopwatch === null) {
    return "stopwatch=unreadable";
  }
  return (
    `stopwatch=${hex(stopwatch.pointer)} ` +
    `stopwatch_base=${stopwatch.base} ` +
    `stopwatch_accumulated=${stopwatch.accumulated} ` +
    `stopwatch_stopped=${stopwatch.stopped}`
  );
}

function elapsedNow(object) {
  try {
    return callStopwatchElapsed(ptr(object).add(0xac));
  } catch (error) {
    counters.stopwatchReadFailures += 1;
    appendLog(
      "stopwatch_read_error",
      `object=${pointerOrQuestion(object)} error=${String(error)}`,
    );
    return null;
  }
}

function readMusicState(object) {
  if (object === null || object.isNull()) {
    return null;
  }
  return {
    seekLo: readU32Safe(object.add(0x98)),
    seekHi: readU32Safe(object.add(0x9c)),
    paused: readU8Safe(object.add(0xa5)),
    childHead: readPointerSafe(object.add(0xa8)),
    playBlock: readPointerSafe(object.add(0xb4)),
    handleId: readU32Safe(object.add(0xbc)),
  };
}

function musicStateDetail(state) {
  if (state === null) {
    return "music_state=unreadable";
  }
  const seek =
    state.seekLo === null || state.seekHi === null
      ? "?"
      : state.seekHi * 4294967296 + state.seekLo;
  return (
    `music_seek_u64=${seek} ` +
    `music_paused=${state.paused === null ? "?" : state.paused} ` +
    `music_child_head=${state.childHead === null ? "?" : hex(state.childHead)} ` +
    `music_play_block=${state.playBlock === null ? "?" : hex(state.playBlock)} ` +
    `music_handle_id=${state.handleId === null ? "?" : state.handleId}`
  );
}

/*
 * v39: the CRI source description that FUN_01333139 copies into every fresh
 * voice. Read-only decompile (2026-12-05) gives the field mapping:
 *
 *   music+0x8c -> voice+0x50   source type  (0 = "set data first" error)
 *   music+0x90 -> voice+0x54   source parameter A
 *   music+0x94 -> voice+0x58   source parameter B
 *   music+0x98/+0x9c           u64 start time; only the type<4 branch reads it
 *   music+0xa4                 "started" byte, set to 1 on every voice start
 *
 * FUN_01333139 branches on (music+0x8c < 4):
 *   <4 : builds the play descriptor from +0x98/+0x9c then calls
 *        FUN_01378f49 (the plain "start at this time" path)
 *   >=4: calls FUN_013341f7, which uses +0x90/+0x94 instead, and never
 *        consumes +0x98. Writing +0x98 on such a source therefore cannot
 *        move playback, which matches v38: the voice was recreated and the
 *        new handle took over, yet the music continued from the pause point.
 *
 * Sampling is only used on pause/seek paths, never per frame.
 */
function readMusicSeekBlock(object) {
  if (object === null || object.isNull() || !pointerMapped(object)) {
    return null;
  }
  return {
    type: readU32Safe(object.add(0x8c)),
    srcA: readU32Safe(object.add(0x90)),
    srcB: readU32Safe(object.add(0x94)),
    seekLo: readU32Safe(object.add(0x98)),
    seekHi: readU32Safe(object.add(0x9c)),
    started: readU8Safe(object.add(0xa4)),
  };
}

function musicSeekBlockDetail(block) {
  if (block === null) {
    return "seek_block=unavailable";
  }
  const seek =
    block.seekLo === null || block.seekHi === null
      ? null
      : block.seekHi * 4294967296 + block.seekLo;
  return (
    `music_type=${block.type === null ? "?" : block.type} ` +
    `music_90=${block.srcA === null ? "?" : block.srcA} ` +
    `music_94=${block.srcB === null ? "?" : block.srcB} ` +
    `music_98_9c_u64=${seek === null ? "?" : seek} ` +
    `music_a4=${block.started === null ? "?" : block.started}`
  );
}

function seekBranchName(type) {
  if (type === null) {
    return "unknown";
  }
  return type < 4 ? "direct_98" : `type_${type}_90_94`;
}

/* ---------------------------------------------------------------- *
 * ADX2 playback position (read-only)
 *
 * The raw 64-bit playback counter is captured by an Interceptor on
 * FUN_01332214 (called from within FUN_0132cf00), the innermost counter
 * getter. The observer caches EDX:EAX into lastAudioPositionCache.
 * The probe
 * still measures units/second from the actual samples, because a wrong unit
 * assumption would silently produce a plausible but useless phase number.
 *
 * Every phase value is relative to the first sample of the run, so the
 * unknown counter origin cancels out:
 *   phase_s = (scene + 0x300 - scene_origin) - (raw - raw_origin) / units
 * Positive means the chart clock is ahead of the audio position.
 * ---------------------------------------------------------------- */

const audioPhase = {
  originRaw: null,
  originScene: null,
  unitsPerSecond: null,
  unitsMeasured: null,
  lastUnitSample: null,
  last: null,
  samples: 0,
  failures: 0,
  pauseIndex: 0,
  cumulativeGainS: 0,
  lastSampleAtMs: 0,
  lastPauseSampleAtMs: 0,
  pausePhaseBeforeS: null,
  pausePhaseAtCallS: null,
  pausePhaseAfterResumeS: null,
  traceBaselineS: null,
  pauseElapsedMinusAudioMs: null,
  pauseAudioStopDeltaMs: null,
  pauseAudioMsAtAnchor: null,
  pauseElapsedAtAnchor: null,
  pauseAudioHoldVsAnchorMs: null,
  pauseAudioResumeDeltaMs: null,
  pauseAnchorErrorAfterMs: null,
  pauseAnchorSource: null,
  pauseAnchorMeasuredDeltaMs: null,
  pauseElapsedMinusAudioHoldMs: null,
  pauseSceneMinusAudioAtCallMs: null,
  pauseSyncHoldFrames: null,
  pauseSyncCorrectionMs: null,
  pauseMsBeforeCall: null,
  pauseMsAtAnchor: null,
  pauseMsStopDelta: null,
  pauseMsFirstPausedFrame: null,
  pauseMsFrozenAtResume: null,
  pauseMsAfterResume: null,
  pauseMsResumeDelta: null,
  tracePrev: null,
};

/*
 * Read the last raw audio counter captured from FUN_01332214, the
 * innermost function that actually computes the 64-bit playback
 * counter (called from within FUN_0132cf00's lock/call/unlock).
 * The observer reads EDX:EAX on every call and caches it; we never
 * need to invoke any game function ourselves.
 *
 * FUN_01332214 is called by the game on its own timing paths; during
 * active playback it fires at least once per content-clock tick.
 * Stale readings (>2 s without an update) are treated as unreadable.
 */
function readAudioRaw() {
  if (!AUDIO_RAW_PATH_ENABLED) {
    return null;
  }
  const cache = lastAudioPositionCache;
  if (cache === null || cache.raw === null) {
    return null;
  }
  if (Date.now() - cache.wallMs > 2000) {
    return null;
  }
  return {
    handle: null,
    raw: cache.raw,
    rawText: cache.rawText,
  };
}

function snapUnitsPerSecond(estimate) {
  if (estimate === null || !Number.isFinite(estimate) || estimate <= 0) {
    return null;
  }
  /*
   * Only two candidates are plausible for a CRI playback counter: 1000
   * (milliseconds) and 1000000 (microseconds). Snapping within 2% keeps the
   * phase from wobbling while the estimate is still young.
   */
  for (const candidate of [AUDIO_UNITS_HINT, 1000000]) {
    if (Math.abs(estimate - candidate) / candidate < 0.02) {
      return candidate;
    }
  }
  return estimate;
}

function resetAudioPhase() {
  audioPhase.originRaw = null;
  audioPhase.originScene = null;
  audioPhase.unitsPerSecond = null;
  audioPhase.unitsMeasured = null;
  audioPhase.lastUnitSample = null;
  audioPhase.last = null;
  audioPhase.samples = 0;
  audioPhase.failures = 0;
  audioPhase.pauseIndex = 0;
  audioPhase.cumulativeGainS = 0;
  audioPhase.lastSampleAtMs = 0;
  audioPhase.lastPauseSampleAtMs = 0;
  audioPhase.pausePhaseBeforeS = null;
  audioPhase.pausePhaseAtCallS = null;
  audioPhase.pausePhaseAfterResumeS = null;
  audioPhase.traceBaselineS = null;
  audioPhase.pauseElapsedMinusAudioMs = null;
  audioPhase.pauseAudioStopDeltaMs = null;
  audioPhase.pauseAudioMsAtAnchor = null;
  audioPhase.pauseElapsedAtAnchor = null;
  audioPhase.pauseAudioHoldVsAnchorMs = null;
  audioPhase.pauseAudioResumeDeltaMs = null;
  audioPhase.pauseAnchorErrorAfterMs = null;
  audioPhase.pauseAnchorSource = null;
  audioPhase.pauseAnchorMeasuredDeltaMs = null;
  audioPhase.pauseElapsedMinusAudioHoldMs = null;
  audioPhase.pauseSceneMinusAudioAtCallMs = null;
  audioPhase.pauseSyncHoldFrames = null;
  audioPhase.pauseSyncCorrectionMs = null;
  audioPhase.pauseMsBeforeCall = null;
  audioPhase.pauseMsAtAnchor = null;
  audioPhase.pauseMsStopDelta = null;
  audioPhase.pauseMsFirstPausedFrame = null;
  audioPhase.pauseMsFrozenAtResume = null;
  audioPhase.pauseMsAfterResume = null;
  audioPhase.pauseMsResumeDelta = null;
  audioPhase.tracePrev = null;
}

function takeAudioSample(sceneObject) {
  const sceneClock = readSceneClock();
  const rawSample = readAudioRaw();
  const sample = {
    raw: rawSample === null ? null : rawSample.raw,
    rawText: rawSample === null ? "?" : rawSample.rawText,
    handle: rawSample === null ? null : rawSample.handle,
    sceneClock,
    audioMs: null,
    phaseS: null,
    wallMs: Date.now(),
  };
  void sceneObject;
  if (rawSample === null || sceneClock === null) {
    return sample;
  }
  if (audioPhase.originRaw === null) {
    audioPhase.originRaw = rawSample.raw;
    audioPhase.originScene = sceneClock;
  }
  /*
   * Estimate the counter rate from the delta against the previous sample,
   * not from the span since the origin: if the stream sits at 0 for an
   * intro that span would divide real progress by a longer wall time and
   * lock in a wrong unit. Consecutive deltas only compare moving spans.
   */
  const unitPrev = audioPhase.lastUnitSample;
  if (unitPrev !== null) {
    const sceneSpan = sceneClock - unitPrev.sceneClock;
    const rawSpan = Number(rawSample.raw - unitPrev.raw);
    if (sceneSpan >= 0.25 && rawSpan > 0) {
      audioPhase.unitsMeasured = rawSpan / sceneSpan;
      if (audioPhase.unitsPerSecond === null) {
        audioPhase.unitsPerSecond = snapUnitsPerSecond(
          audioPhase.unitsMeasured,
        );
      }
    }
  }
  audioPhase.lastUnitSample = {
    raw: rawSample.raw,
    sceneClock,
  };
  if (audioPhase.unitsPerSecond === null) {
    return sample;
  }
  sample.audioMs =
    (Number(rawSample.raw) * 1000) / audioPhase.unitsPerSecond;
  sample.phaseS =
    sceneClock -
    audioPhase.originScene -
    Number(rawSample.raw - audioPhase.originRaw) /
      audioPhase.unitsPerSecond;
  audioPhase.last = sample;
  audioPhase.samples += 1;
  return sample;
}

function audioSampleDetail(sample) {
  if (sample === null) {
    return "audio=unreadable";
  }
  return (
    `audio_raw=${sample.rawText} ` +
    `audio_handle=${sample.handle === null ? "?" : sample.handle} ` +
    `audio_ms=${
      sample.audioMs === null ? "?" : formatNumber(sample.audioMs)
    } ` +
    `phase_s=${
      sample.phaseS === null ? "?" : formatNumber(sample.phaseS)
    } ` +
    `audio_units=${
      audioPhase.unitsPerSecond === null
        ? "?"
        : formatNumber(audioPhase.unitsPerSecond)
    } ` +
    `audio_units_measured=${
      audioPhase.unitsMeasured === null
        ? "?"
        : formatNumber(audioPhase.unitsMeasured)
    } ` +
    `scene_300=${
      sample.sceneClock === null ? "?" : formatNumber(sample.sceneClock)
    }`
  );
}

function phaseVerdict(gainS) {
  if (gainS === null) {
    return "unknown";
  }
  if (gainS > 0.002) {
    return "chart_ahead";
  }
  if (gainS < -0.002) {
    return "chart_behind";
  }
  return "stable";
}

/*
 * Low-rate read-only snapshot for the heartbeat and the pause/resume log
 * lines. It calls the game Stopwatch reader, so it must stay out of the
 * per-frame scene gate.
 */
function observationDetail(sceneObject) {
  const scene =
    sceneObject === undefined || sceneObject === null
      ? pauseActive
        ? pausedSceneObject
        : lastSceneObject
      : sceneObject;
  const music = musicObject === null ? null : readMusicState(musicObject);
  let block = "pb_2ac=? pb_2b0=?";
  if (
    music !== null &&
    music.playBlock !== null &&
    pointerMapped(music.playBlock)
  ) {
    const f2ac = readU32Safe(ptr(music.playBlock).add(0x2ac));
    const f2b0 = readU32Safe(ptr(music.playBlock).add(0x2b0));
    block = `pb_2ac=${f2ac === null ? "?" : f2ac} ` +
      `pb_2b0=${f2b0 === null ? "?" : f2b0}`;
  }
  /*
   * The Stopwatch is only valid while a run is armed. v12 kept calling the
   * reader after the chart scene was torn down, which produced 614 access
   * violations by the end of the session.
   */
  const elapsed =
    runActive && scene !== null && pointerMapped(scene)
      ? elapsedNow(scene)
      : null;
  const elapsedText = runActive
    ? elapsed === null
      ? "?"
      : elapsed
    : "skipped";
  return (
    `${timelineDetail(readTimelineFields(scene))} ` +
    `stopwatch_elapsed=${elapsedText} ` +
    `${musicStateDetail(music)} ${block}`
  );
}

/* ---------------------------------------------------------------- *
 * Note pool observation (read-only)
 *
 * NotesManager keeps the note object pointers in the vector at +0x2DC with
 * 4-byte elements, in chart order. The first element whose start is still in
 * the future is therefore the next note the player will see, which is what a
 * forward seek has to skip over and what a rewind has to restore.
 * ---------------------------------------------------------------- */

function pointerValue(value) {
  if (value === null || value === undefined) {
    return null;
  }
  return parseInt(value.toString(), 16);
}

function stateHistogram(counts) {
  const parts = [];
  for (let state = 0; state < counts.length; state += 1) {
    if (counts[state] !== 0) {
      parts.push(`${state}:${counts[state]}`);
    }
  }
  return parts.length === 0 ? "none" : parts.join(",");
}

function vtableHistogram(counts) {
  const entries = [];
  for (const [vtable, count] of counts) {
    entries.push({ vtable, count });
  }
  entries.sort((left, right) => right.count - left.count);
  return entries.length === 0
    ? "none"
    : entries
        .slice(0, 8)
        .map((entry) => `${formatHex32(entry.vtable)}x${entry.count}`)
        .join(",");
}

function readNotePool(object, detailed) {
  if (object === null || !pointerMapped(object)) {
    return { ok: false, reason: "object_unmapped" };
  }
  const base = ptr(object);
  const beginPtr = readPointerSafe(base.add(NOTE_POOL.begin));
  const endPtr = readPointerSafe(base.add(NOTE_POOL.end));
  const capPtr = readPointerSafe(base.add(NOTE_POOL.capacity));
  if (beginPtr === null || endPtr === null || capPtr === null) {
    return { ok: false, reason: "vector_header_unreadable" };
  }
  const beginValue = pointerValue(beginPtr);
  const endValue = pointerValue(endPtr);
  const capValue = pointerValue(capPtr);
  const sceneClock = readFloatSafe(base.add(NOTE_POOL.sceneClock));
  const seekBase = readFloatSafe(base.add(NOTE_POOL.seekBase));

  if (beginValue === 0 && endValue === 0) {
    return {
      ok: true,
      empty: true,
      reason: "empty",
      count: 0,
      capacityCount: null,
      begin: beginPtr,
      end: endPtr,
      sceneClock,
      seekBase,
      zeroCount: 0,
      pastZero: 0,
      unreadable: 0,
      stateCounts: new Array(8).fill(0),
      vtableCounts: new Map(),
      minStart: null,
      maxStart: null,
      nextPending: null,
    };
  }
  if (beginValue < 0x10000 || endValue < beginValue) {
    return {
      ok: false,
      reason:
        `vector_header_implausible begin=${formatHex32(beginValue)} ` +
        `end=${formatHex32(endValue)}`,
    };
  }
  const count = Math.floor((endValue - beginValue) / 4);
  if (count > NOTE_POOL.maxNotes) {
    return { ok: false, reason: `count_implausible count=${count}` };
  }
  if (!pointerMapped(beginPtr)) {
    return { ok: false, reason: "vector_begin_unmapped" };
  }
  const capacityCount =
    capValue !== null && capValue >= beginValue
      ? Math.floor((capValue - beginValue) / 4)
      : null;

  const stateCounts = new Array(8).fill(0);
  const vtableCounts = new Map();
  const rows = detailed ? [] : null;
  const pendingRows = detailed ? [] : null;
  const rawRows = detailed ? [] : null;
  const elements = detailed ? [] : null;
  let zeroCount = 0;
  let pastZero = 0;
  let unreadable = 0;
  let minStart = null;
  let maxStart = null;
  let nextPending = null;
  let nextPendingIndex = -1;

  for (let index = 0; index < count; index += 1) {
    const note = readPointerSafe(beginPtr.add(index * 4));
    if (note === null || note.isNull() || !pointerMapped(note)) {
      unreadable += 1;
      continue;
    }
    const vtable = readU32Safe(note);
    const start = readFloatSafe(note.add(NOTE_POOL.startTime));
    const state = readU8Safe(note.add(NOTE_POOL.state));
    if (elements !== null && elements.length < 16) {
      elements.push({ index, object: note });
    }
    if (vtable !== null) {
      vtableCounts.set(vtable, (vtableCounts.get(vtable) || 0) + 1);
    }
    if (state !== null && state < stateCounts.length) {
      stateCounts[state] += 1;
    }
    if (state === 0) {
      zeroCount += 1;
      if (
        nextPendingIndex < 0 &&
        start !== null &&
        sceneClock !== null &&
        start > sceneClock
      ) {
        nextPendingIndex = index;
        nextPending = start;
      }
    }
    if (start !== null) {
      if (minStart === null || start < minStart) {
        minStart = start;
      }
      if (maxStart === null || start > maxStart) {
        maxStart = start;
      }
      if (state === 0 && sceneClock !== null && start <= sceneClock) {
        pastZero += 1;
      }
    }
    if (!detailed) {
      continue;
    }
    const expireNormal = readFloatSafe(note.add(NOTE_POOL.expireNormal));
    const expireHold = readFloatSafe(note.add(NOTE_POOL.expireHold));
    const rowText =
      `i=${index} note=${hex(note)} vt=${formatHex32(vtable)} ` +
      `start=${formatNumber(start)} state=${state === null ? "?" : state} ` +
      `exp48=${formatNumber(expireNormal)} exp49=${formatNumber(expireHold)}`;
    if (index < 20 || index >= count - 5) {
      rows.push(rowText);
    }
    if (state === 0 && pendingRows.length < 12) {
      pendingRows.push(rowText);
    }
    if (rawRows !== null && index < 3) {
      const dwords = [];
      for (let word = 0; word < 32; word += 1) {
        dwords.push(formatHex32(readU32Safe(note.add(word * 4))));
      }
      rawRows.push(`i=${index} note=${hex(note)} dwords=${dwords.join(",")}`);
    }
  }

  return {
    ok: true,
    empty: false,
    reason: "ok",
    count,
    capacityCount,
    begin: beginPtr,
    end: endPtr,
    sceneClock,
    seekBase,
    zeroCount,
    pastZero,
    unreadable,
    stateCounts,
    vtableCounts,
    minStart,
    maxStart,
    nextPending,
    rows,
    pendingRows,
    rawRows,
    elements,
  };
}

function notePoolDetail(object) {
  const pool = readNotePool(object, false);
  if (!pool.ok) {
    return `note_pool=unreadable:${pool.reason}`;
  }
  if (pool.empty) {
    return "note_pool=empty";
  }
  return (
    `note_pool=${pool.count}/` +
    `${pool.capacityCount === null ? "?" : pool.capacityCount} ` +
    `note_zero=${pool.zeroCount} note_past=${pool.pastZero} ` +
    `note_next=${formatNumber(pool.nextPending)} ` +
    `note_states=${stateHistogram(pool.stateCounts)}`
  );
}

/* ---------------------------------------------------------------- *
 * v35 note-group scan (read-only, F6 only)
 *
 * Each of the 11 pool elements owns several std::vector-style triples.
 * v34's raw dword dump already shows the shape: element 0 has
 *   +0x34 -> 0x6e53f5a0 / 0x6e53f5e8 / 0x6e53f5e8   (18 entries)
 *   +0x58 -> 0x6f50fe88 / 0x6f50fe8c / 0x6f50fe8c   ( 1 entry )
 *   +0x68 -> 0x6e42d428 / 0x6e42d468 / 0x6e42d468   (16 entries)
 * so the per-note arrays are one level below the pool. The scan finds every
 * plausible triple, classifies the element type by its first dword, and
 * samples the FUN_00c444b0 fields on the first objects so the log can show
 * whether +0x90 is really a chart time in seconds.
 * ---------------------------------------------------------------- */

const HOLDER_SCAN = {
  from: 0x04,
  to: 0x2d0,
  maxVectors: 8,
  maxSample: 4,
  maxCount: 4096,
  maxCapacity: 8192,
  maxDeepVectors: 2,
  timeishMin: -10,
  timeishMax: 2000,
};

function heapPointer(value) {
  return (
    value !== null &&
    value >= 0x01000000 &&
    value < 0xf0000000 &&
    (value & 3) === 0
  );
}

function plausibleVtable(value) {
  return value !== null && value >= 0x01800000 && value < 0x01b00000;
}

function holderVectorKind(begin, count) {
  if (count === 0) {
    return "empty";
  }
  const first = readU32Safe(ptr(begin));
  if (first === null) {
    return "unreadable";
  }
  if (plausibleVtable(first)) {
    return "inline";
  }
  if (
    heapPointer(first) &&
    pointerMapped(ptr(first)) &&
    plausibleVtable(readU32Safe(ptr(first)))
  ) {
    return "ptr";
  }
  if (heapPointer(first)) {
    return "ptr_raw";
  }
  return "raw";
}

function holderElementObject(begin, index, kind) {
  if (kind !== "ptr") {
    return null;
  }
  const value = readU32Safe(ptr(begin).add(index * 4));
  if (value === null || !heapPointer(value) || !pointerMapped(ptr(value))) {
    return null;
  }
  return ptr(value);
}

function holderVectorSample(begin, count, kind) {
  const parts = [];
  const take = Math.min(count, HOLDER_SCAN.maxSample);
  for (let index = 0; index < take; index += 1) {
    const slot = readU32Safe(ptr(begin).add(index * 4));
    if (slot === null) {
      parts.push("?");
      continue;
    }
    const object = holderElementObject(begin, index, kind);
    if (object === null) {
      parts.push(formatHex32(slot));
      continue;
    }
    const vtable = readU32Safe(object);
    const start = readFloatSafe(object.add(NOTE_POOL.startTime));
    const state = readU8Safe(object.add(NOTE_POOL.state));
    parts.push(
      `${formatHex32(vtable)}:t${formatNumber(start)}:` +
        `s${state === null ? "?" : state}`,
    );
  }
  return parts.join(",");
}

/*
 * Float fields inside [timeishMin, timeishMax] are the only candidates for a
 * chart time in this engine: a 60 Hz tick clock and a millisecond position
 * both land in that band, while pointers and vtable addresses do not.
 */
function timeishFields(object, limit) {
  if (object === null) {
    return "n/a";
  }
  const parts = [];
  for (let off = 0; off <= 0x13c; off += 4) {
    const value = readFloatSafe(object.add(off));
    if (value === null || !Number.isFinite(value)) {
      continue;
    }
    if (value < HOLDER_SCAN.timeishMin || value > HOLDER_SCAN.timeishMax) {
      continue;
    }
    if (Math.abs(value) < 0.0001) {
      continue;
    }
    parts.push(`${formatHex32(off)}f=${value.toFixed(3)}`);
    if (parts.length >= limit) {
      break;
    }
  }
  return parts.length === 0 ? "none" : parts.join(",");
}

function millisecondFields(object, limit) {
  if (object === null) {
    return "n/a";
  }
  const parts = [];
  for (let off = 0; off <= 0x13c; off += 4) {
    const value = readU32Safe(object.add(off));
    if (value === null) {
      continue;
    }
    if (value < 1000 || value > 3600000) {
      continue;
    }
    parts.push(`${formatHex32(off)}u=${value}`);
    if (parts.length >= limit) {
      break;
    }
  }
  return parts.length === 0 ? "none" : parts.join(",");
}

function objectDwords(object, maxBytes) {
  if (object === null) {
    return "n/a";
  }
  const parts = [];
  for (let off = 0; off < maxBytes; off += 4) {
    parts.push(formatHex32(readU32Safe(object.add(off))));
  }
  return parts.join(",");
}

function scanHolderVectors(index, object, deep) {
  const base = ptr(object);
  const found = [];
  for (let off = HOLDER_SCAN.from; off <= HOLDER_SCAN.to; off += 4) {
    const begin = readU32Safe(base.add(off));
    const end = readU32Safe(base.add(off + 4));
    const cap = readU32Safe(base.add(off + 8));
    if (!heapPointer(begin) || end === null || cap === null) {
      continue;
    }
    if (end < begin || cap < end) {
      continue;
    }
    if ((end - begin) % 4 !== 0 || (cap - begin) % 4 !== 0) {
      continue;
    }
    const count = (end - begin) / 4;
    const capacity = (cap - begin) / 4;
    if (count > HOLDER_SCAN.maxCount || capacity > HOLDER_SCAN.maxCapacity) {
      continue;
    }
    if (count === 0 && capacity === 0) {
      continue;
    }
    if (!pointerMapped(ptr(begin))) {
      continue;
    }
    if (found.length > 0 && found[found.length - 1].off === off - 4) {
      continue;
    }
    found.push({
      off,
      count,
      capacity,
      begin,
      kind: holderVectorKind(begin, count),
    });
    if (found.length >= HOLDER_SCAN.maxVectors) {
      break;
    }
  }
  const lines = [];
  const vtable = readU32Safe(base);
  if (found.length === 0) {
    lines.push(
      `holder i=${index} object=${hex(object)} vt=${formatHex32(vtable)} vectors=none`,
    );
    return lines;
  }
  lines.push(
    `holder i=${index} object=${hex(object)} vt=${formatHex32(vtable)} vectors=` +
      found
        .map((vector) => `${formatHex32(vector.off)}:${vector.count}/${vector.capacity}:${vector.kind}`)
        .join(","),
  );
  for (const vector of found) {
    lines.push(
      `holder_vec i=${index} off=${formatHex32(vector.off)} count=${vector.count} ` +
        `capacity=${vector.capacity} kind=${vector.kind} begin=${hex(ptr(vector.begin))} ` +
        `sample=${holderVectorSample(vector.begin, vector.count, vector.kind)}`,
    );
    if (
      !deep ||
      found.indexOf(vector) >= HOLDER_SCAN.maxDeepVectors ||
      vector.kind !== "ptr"
    ) {
      continue;
    }
    const first = holderElementObject(vector.begin, 0, vector.kind);
    if (first === null) {
      continue;
    }
    lines.push(
      `holder_obj i=${index} off=${formatHex32(vector.off)} object=${hex(first)} ` +
        `timeish=${timeishFields(first, 14)} ` +
        `ms=${millisecondFields(first, 10)}`,
    );
    lines.push(
      `holder_obj_raw i=${index} off=${formatHex32(vector.off)} ` +
        `object=${hex(first)} dwords=${objectDwords(first, 0xe0)}`,
    );
  }
  return lines;
}

/*
 * v34: chart/audio alignment block for the forward/backward work. Every
 * field is read-only. The playing node is the only place a real playback
 * handle exists (musicObject+0xbc is 0 or 0xffffffff in practice), so the
 * FUN_0132c894 snapshot is taken on that node and its int64 position
 * (out[2..3]) is reported in microseconds.
 */

/*
 * v35: the sound-manager tree never exposes the music node (status 0,
 * handle 0xffffffff), but the voice chain in musicObject+0xa8 is live
 * (v28: one voice, commitable). Each voice's inner player is the CRI
 * player that actually owns playback. Two F6 presses inside one song are
 * enough to identify the position field: it must advance by ~1000 per
 * second while every other candidate stays still.
 */
function musicPlayerScanLines() {
  const lines = [];
  if (musicObject === null || !pointerMapped(musicObject)) {
    lines.push("music_player_scan=no_music_object");
    return lines;
  }
  const chain = inspectMusicVoices();
  lines.push(
    `music_player_scan voices=${chain.total} commitable=${chain.commitable} ` +
      `reason=${chain.reason} head=${chain.head === null ? "?" : hex(chain.head)}`,
  );
  for (const node of chain.nodes.slice(0, 2)) {
    if (node.inner === null || !pointerMapped(node.inner)) {
      lines.push(`music_player node=${hex(node.node)} inner=unmapped`);
      continue;
    }
    const inner = node.inner;
    lines.push(
      `music_player node=${hex(node.node)} voice=${hex(node.voice)} ` +
        `inner=${hex(inner)} vtable=${formatHex32(readU32Safe(inner))} ` +
        `ms_fields=${millisecondFields(inner, 12)} ` +
        `timeish=${timeishFields(inner, 12)}`,
    );
    lines.push(
      `music_player_raw inner=${hex(inner)} dwords=${objectDwords(inner, 0x60)}`,
    );
  }
  return lines;
}

/*
 * v35: the official seek chain FUN_01260530 resolves `item` from the
 * manager, then uses item+0xC as the music object, item+0xA8 as the target
 * time and stores arg5/arg3/arg4 at item+0x54/+0x58/+0x5C. If item really
 * is musicObject-0xC, those fields should change when the game seeks and
 * stay put during plain playback, which makes them identifiable without
 * guessing units.
 */
function u32PairToDouble(lo, hi) {
  const buffer = new ArrayBuffer(8);
  const view = new DataView(buffer);
  view.setUint32(0, lo >>> 0, true);
  view.setUint32(4, hi >>> 0, true);
  return view.getFloat64(0, true);
}

function seekItemLines() {
  if (musicObject === null || !pointerMapped(musicObject)) {
    return ["seek_item=no_music_object"];
  }
  const item = ptr(musicObject).sub(0x0c);
  if (!pointerMapped(item)) {
    return ["seek_item=item_unmapped"];
  }
  const lo = readU32Safe(item.add(0xa8));
  const hi = readU32Safe(item.add(0xac));
  const u64 = lo === null || hi === null ? null : hi * 4294967296 + lo;
  const asDouble =
    lo === null || hi === null ? null : u32PairToDouble(lo, hi);
  return [
    `seek_item item=${hex(item)} music_object=${hex(ptr(musicObject))} ` +
      `delta=${musicObject.sub(item)} ` +
      `i54=${readU32Safe(item.add(0x54))} ` +
      `i58=${readU32Safe(item.add(0x58))} ` +
      `i5c=${readU32Safe(item.add(0x5c))} ` +
      `a8_u64=${u64} a8_f64=${formatNumber(asDouble)} ` +
      `a8_f32=${formatNumber(readFloatSafe(item.add(0xa8)))} ` +
      `item_vtable=${formatHex32(readU32Safe(item))}`,
  ];
}

function musicTimeSnapshotDetail(now) {
  const parts = [];
  let musicMs = null;
  parts.push(`music_object=${pointerOrQuestion(musicObject)}`);
  const state = musicObject === null ? null : readMusicState(musicObject);
  if (state === null) {
    parts.push("music_state=unreadable");
  } else {
    const seek =
      state.seekLo === null || state.seekHi === null
        ? null
        : state.seekHi * 4294967296 + state.seekLo;
    parts.push(`music_seek_u64=${seek === null ? "?" : seek}`);
    parts.push(`music_seek_ms=${seek === null ? "?" : formatNumber(seek)}`);
    parts.push(`music_paused=${state.paused === null ? "?" : state.paused}`);
    parts.push(
      `music_voice_head=${state.childHead === null ? "?" : hex(state.childHead)}`,
    );
  }

  const probe = soundProbe();
  if (!probe.ok) {
    parts.push("music_nodes=manager_unavailable");
    return { text: parts.join(" "), musicMs };
  }
  const candidates = probe.nodes.filter(
    (node) =>
      node.status === 2 &&
      node.handle !== null &&
      node.handle !== 0 &&
      node.handle !== 0xffffffff,
  );
  parts.push(`music_nodes=${probe.nodes.length}`);
  parts.push(`music_playing_nodes=${candidates.length}`);
  if (candidates.length === 0) {
    const brief = probe.nodes
      .slice(0, 6)
      .map(
        (node) =>
          `${node.address}:status${node.status === null ? "?" : node.status}` +
          `:handle${node.handle === null ? "?" : node.handle}`,
      )
      .join(",");
    parts.push(`music_node_brief=${brief === "" ? "none" : brief}`);
    return { text: parts.join(" "), musicMs };
  }

  const node = candidates[0];
  parts.push(`music_node=${node.address}`);
  parts.push(`music_node_status=${node.status}`);
  parts.push(`music_node_rate=${formatNumber(node.rate)}`);
  parts.push(`music_node_handle=${node.handle}`);
  try {
    for (let index = 0; index < 10; index += 1) {
      ptr(audioSnapshotOut).add(index * 4).writeU32(0);
    }
    callAudioSnapshot(node.handle, audioSnapshotOut);
  } catch (error) {
    parts.push(`music_snapshot=call_error`);
    parts.push(`music_snapshot_error=${String(error)}`);
    return { text: parts.join(" "), musicMs };
  }
  const raw = snapshotDwords();
  if (raw.some((value) => value === null)) {
    parts.push("music_snapshot=buffer_unreadable");
    return { text: parts.join(" "), musicMs };
  }
  parts.push(`music_snapshot_raw=${raw.map((value) => formatHex32(value)).join(",")}`);
  const posA = raw[1] + signed32(raw[2]) * 4294967296;
  const posB = signed32(raw[2]) + signed32(raw[3]) * 4294967296;
  parts.push(`music_pos_a=${formatDuration(posA)}`);
  parts.push(`music_pos_us=${posB}`);
  parts.push(`music_pos_ms=${formatDuration(posB / 1000)}`);
  musicMs = posB / 1000;
  const sceneClock = readSceneClock();
  const t13c =
    lastSceneObject !== null && pointerMapped(lastSceneObject)
      ? readFloatSafe(ptr(lastSceneObject).add(0x13c))
      : null;
  if (sceneClock !== null) {
    parts.push(`clock_scene_minus_music_ms=${formatDuration(
      sceneClock * 1000 - posB / 1000,
    )}`);
  }
  if (t13c !== null) {
    parts.push(`clock_gate_minus_music_ms=${formatDuration(
      t13c * 1000 - posB / 1000,
    )}`);
  }
  parts.push(`clock_wall_ms=${now}`);
  return { text: parts.join(" "), musicMs };
}

function dumpNotePool(gateObject) {
  const now = Date.now();
  const notesManager = resolveNoteScene();
  const target = notesManager !== null ? notesManager : gateObject;
  const pool = readNotePool(target, true);
  const ownerText =
    `gate_object=${pointerOrQuestion(gateObject)} ` +
    `notes_manager=${pointerOrQuestion(notesManager)} ` +
    `same_as_gate=${samePointer(notesManager, gateObject)} ` +
    `pool_source=${notesManager !== null ? "notes_manager" : "gate_fallback"}`;
  if (!pool.ok) {
    appendLog(
      "note_pool_dump",
      `ok=false ${ownerText} reason=${pool.reason} ` +
        `${gateDetail(now)} ${countersDetail()} ${foregroundDetail()}`,
    );
    return;
  }
  appendLog(
    "note_pool_dump",
    `ok=true ${ownerText} ` +
      `count=${pool.count} capacity=${pool.capacityCount === null ? "?" : pool.capacityCount} ` +
      `begin=${hex(pool.begin)} end=${hex(pool.end)} ` +
      `scene_clock=${formatNumber(pool.sceneClock)} seek_base=${formatNumber(pool.seekBase)} ` +
      `zero=${pool.zeroCount} past_zero=${pool.pastZero} unreadable=${pool.unreadable} ` +
      `states=${stateHistogram(pool.stateCounts)} ` +
      `vtables=${vtableHistogram(pool.vtableCounts)} ` +
      `min_start=${formatNumber(pool.minStart)} max_start=${formatNumber(pool.maxStart)} ` +
      `next_pending=${formatNumber(pool.nextPending)} ` +
      `run_active=${runActive} run_t=${formatNumber(runT)} ` +
      `pause_active=${pauseActive} ${gateDetail(now)} ${countersDetail()}`,
  );
  const time = musicTimeSnapshotDetail(now);
  const stopwatchElapsed = gateObject === null ? null : elapsedNow(gateObject);
  const chartSeconds =
    pool.sceneClock === null ? null : pool.sceneClock / 60;
  appendLog(
    "note_pool_time",
    `scene_clock=${formatNumber(pool.sceneClock)} ` +
      `chart_seconds=${formatNumber(chartSeconds)} ` +
      `gate_t13c=${formatNumber(
        lastSceneObject !== null && pointerMapped(lastSceneObject)
          ? readFloatSafe(ptr(lastSceneObject).add(0x13c))
          : null,
      )} ` +
      `stopwatch_elapsed=${formatNumber(stopwatchElapsed)} ` +
      `clock_offset_ms=${formatNumber(
        stopwatchElapsed === null || chartSeconds === null
          ? null
          : stopwatchElapsed - chartSeconds * 1000,
      )} ` +
      `${time.text} ${gateDetail(now)}`,
  );
  appendLog(
    "note_pool_summary",
    `${ownerText} count=${pool.count} ` +
      `capacity=${pool.capacityCount === null ? "?" : pool.capacityCount} ` +
      `zero=${pool.zeroCount} past_zero=${pool.pastZero} ` +
      `scene_clock=${formatNumber(pool.sceneClock)} ` +
      `next_pending=${formatNumber(pool.nextPending)} ` +
      `states=${stateHistogram(pool.stateCounts)} ` +
      `music_ms=${formatNumber(time.musicMs)}`,
  );
  for (const text of pool.rows || []) {
    appendLog("note_pool_row", text);
  }
  for (const text of pool.pendingRows || []) {
    appendLog("note_pool_pending", text);
  }
  for (const text of pool.rawRows || []) {
    appendLog("note_pool_raw", text);
  }
  if (Array.isArray(pool.elements)) {
    for (const element of pool.elements) {
      for (const text of scanHolderVectors(
        element.index,
        element.object,
        element.index === 0,
      )) {
        appendLog("note_holder", text);
      }
    }
  }
  for (const text of musicPlayerScanLines()) {
    appendLog("music_player", text);
  }
  for (const text of seekItemLines()) {
    appendLog("seek_item", text);
  }
}

function musicReady() {
  if (musicObject === null) {
    return false;
  }
  const state = readMusicState(musicObject);
  return (
    state !== null &&
    state.paused !== null &&
    state.childHead !== null &&
    !state.childHead.isNull()
  );
}

function learnMusicCandidate(object) {
  if (pauseActive || object === null || object.isNull()) {
    return;
  }
  const state = readMusicState(object);
  if (
    state === null ||
    state.paused === null ||
    state.childHead === null ||
    state.childHead.isNull()
  ) {
    return;
  }

  const changed = musicObject === null || !musicObject.equals(object);
  musicObject = object;
  musicObjectLearnedAtMs = Date.now();
  if (changed) {
    counters.musicCandidateChanges += 1;
  }
}

function callMusicPause(pauseValue) {
  const before = readMusicState(musicObject);
  try {
    if (pauseValue !== 0) {
      counters.musicPauseCalls += 1;
    } else {
      counters.musicResumeCalls += 1;
    }
    callPauseMusic(musicObject, pauseValue);
  } catch (error) {
    if (pauseValue !== 0) {
      counters.musicPauseFailures += 1;
    } else {
      counters.musicResumeFailures += 1;
    }
    appendLog(
      "music_call_error",
      `pause_value=${pauseValue} ` +
        `music_object=${pointerOrQuestion(musicObject)} ` +
        `before=${musicStateDetail(before)} error=${String(error)}`,
    );
    return { ok: false, before, after: readMusicState(musicObject) };
  }

  return { ok: true, before, after: readMusicState(musicObject) };
}

/* ---------------------------------------------------------------- *
 * v38 audio seek (chart time -> CRI stream time)
 *
 * The persistent Ghidra audit pinned this chain (all __cdecl, game thread):
 *
 *   FUN_01331e7e(music, stopArg)   stop and tear down the current voices
 *                                  (takes the player lock internally)
 *   FUN_013314bc(music, lo, hi)    write music+0x98 (lo) and CRI parameter
 *                                  id 0x76 (u32 ms); hi < 0, or hi == 0
 *                                  with lo == 0, clears the parameter
 *   FUN_013317ff(music)            build a fresh voice from the current
 *                                  source and parameter table (takes lock)
 *   FUN_01331f0e(music)            re-submit the override table (id 3 pitch)
 *
 * While music+0xa5 is set, FUN_01333139 leaves the new voice's +0x4c flag
 * word at 1, so the voice stays pending; the existing resume call
 * FUN_0132f5a1(music, 0) clears +0xa5 and starts it. FUN_0125fe30 (full
 * play) is deliberately not used: it clears the parameter override table
 * and would drop the user rate.
 *
 * stopArg is only a small status tag in the six in-game callers
 * (0x38..0x3e), so 0x3c is reused and logged verbatim.
 *
 * Called only from endPauseBody, i.e. the scene gate on the game thread,
 * and only for a resume that actually carries a seek.
 * ---------------------------------------------------------------- */

function audioSeekSnapshotDetail(snapshot) {
  if (snapshot === null) {
    return "unavailable";
  }
  return (
    `voices=${snapshot.voices} ` +
    `paused=${snapshot.paused === null ? "?" : snapshot.paused} ` +
    `seek_u64=${snapshot.seekU64 === null ? "?" : snapshot.seekU64} ` +
    `head=${pointerOrQuestion(snapshot.voiceHead)} ` +
    `voice=${pointerOrQuestion(snapshot.firstVoice)} ` +
    `inner=${pointerOrQuestion(snapshot.firstInner)} ` +
    `handle=${snapshot.handleId === null ? "?" : snapshot.handleId} ` +
    `${musicSeekBlockDetail(snapshot.block)} ` +
    `voice_flags_4c=${
      snapshot.voiceFlags === null ? "?" : snapshot.voiceFlags
    } ` +
    `voice_type_50=${
      snapshot.voiceType === null ? "?" : snapshot.voiceType
    } ` +
    `voice_54=${snapshot.voiceA === null ? "?" : snapshot.voiceA} ` +
    `voice_58=${snapshot.voiceB === null ? "?" : snapshot.voiceB}`
  );
}

function readAudioSeekSnapshot(music) {
  const snapshot = {
    ok: false,
    paused: null,
    seekU64: null,
    voices: 0,
    voiceHead: null,
    firstVoice: null,
    firstInner: null,
    handleId: null,
    block: null,
    voiceFlags: null,
    voiceType: null,
    voiceA: null,
    voiceB: null,
  };
  if (music === null || music.isNull() || !pointerMapped(music)) {
    return snapshot;
  }
  const state = readMusicState(music);
  if (state === null) {
    return snapshot;
  }
  snapshot.ok = true;
  snapshot.paused = state.paused;
  snapshot.handleId = state.handleId;
  if (state.seekLo !== null && state.seekHi !== null) {
    snapshot.seekU64 = state.seekHi * 4294967296 + state.seekLo;
  }
  snapshot.block = readMusicSeekBlock(music);
  /*
   * inspectMusicVoices() walks the learned global object; only trust its
   * voice counts when the caller is that same object.
   */
  if (musicObject !== null && music.equals(musicObject)) {
    const chain = inspectMusicVoices();
    snapshot.voices = chain.total;
    snapshot.voiceHead = chain.head;
    if (chain.nodes.length > 0) {
      snapshot.firstVoice = chain.nodes[0].voice;
      snapshot.firstInner = chain.nodes[0].inner;
      const voice = chain.nodes[0].voice;
      if (voice !== null && pointerMapped(voice)) {
        snapshot.voiceFlags = readU32Safe(voice.add(0x4c));
        snapshot.voiceType = readU32Safe(voice.add(0x50));
        snapshot.voiceA = readU32Safe(voice.add(0x54));
        snapshot.voiceB = readU32Safe(voice.add(0x58));
      }
    }
  }
  return snapshot;
}

function seekAudioToChartTarget(chartTargetS) {
  const result = {
    ok: false,
    reason: "unavailable",
    targetMs: null,
    stopArg: AUDIO_SEEK_STOP_ARG,
    stopMs: null,
    startMs: null,
    voiceReturn: null,
    branch: null,
    before: null,
    afterStop: null,
    afterStart: null,
    after: null,
    pitch: null,
    error: null,
  };
  if (chartTargetS === null || !Number.isFinite(chartTargetS)) {
    result.reason = "no_target";
    return result;
  }
  const music = musicObject;
  if (music === null || music.isNull() || !pointerMapped(music)) {
    result.reason = "music_object_unavailable";
    return result;
  }
  const targetMs = Math.max(0, Math.round(chartTargetS * 1000));
  if (targetMs > 0x7fffffff) {
    result.reason = "target_out_of_range";
    return result;
  }
  result.targetMs = targetMs;
  const before = readAudioSeekSnapshot(music);
  result.before = before;
  if (!before.ok) {
    result.reason = "music_state_unreadable";
    return result;
  }
  /*
   * Only touch the stream when it is actually held. With no voice there is
   * nothing to move, and a player that is not paused would be stopped and
   * left silent, so both cases fall back to a chart-only seek.
   */
  if (before.voices === 0) {
    result.reason = "no_voices";
    return result;
  }
  if (before.paused !== 1) {
    result.reason = "music_not_paused";
    return result;
  }
  const stopStartedMs = Date.now();
  try {
    callAudioStop(ptr(music), AUDIO_SEEK_STOP_ARG);
  } catch (error) {
    result.reason = "stop_error";
    result.error = String(error);
    return result;
  }
  result.stopMs = Date.now() - stopStartedMs;
  result.afterStop = readAudioSeekSnapshot(music);
  try {
    callAudioSeekSet(ptr(music), targetMs, 0);
  } catch (error) {
    result.reason = "seek_set_error";
    result.error = String(error);
    return result;
  }
  const startStartedMs = Date.now();
  try {
    result.voiceReturn = callAudioVoiceStart(ptr(music)) >>> 0;
  } catch (error) {
    result.reason = "voice_start_error";
    result.error = String(error);
    return result;
  }
  result.startMs = Date.now() - startStartedMs;
  result.afterStart = readAudioSeekSnapshot(music);
  result.pitch = commitMusicPitch();
  result.after = readAudioSeekSnapshot(music);
  result.branch = seekBranchName(
    result.after !== null && result.after.block !== null
      ? result.after.block.type
      : null,
  );
  /*
   * v39: FUN_013317ff is a void function, so its EAX is not an error code -
   * in v38 it was simply the new handle id. Judge the result from the state
   * instead: a fresh voice must exist and must still be pending on the
   * pause flag so that the resume call starts it at the seek target.
   */
  const landed = result.afterStart;
  const voiceReady =
    landed !== null && landed.ok && landed.voices > 0 && landed.paused === 1;
  result.ok = voiceReady;
  if (voiceReady) {
    result.reason = "voice_ready";
  } else if (landed === null || landed.paused === null) {
    result.reason = "voice_state_unreadable";
  } else if (landed.voices === 0) {
    result.reason = "voice_missing_after_start";
  } else {
    result.reason = `voice_not_pending paused=${landed.paused}`;
  }
  return result;
}

function audioSeekDetail(result) {
  if (result === null) {
    return "audio_seek=not_attempted";
  }
  return (
    `audio_seek_ok=${result.ok ? 1 : 0} ` +
    `audio_seek_reason=${result.reason} ` +
    `target_ms=${result.targetMs === null ? "?" : result.targetMs} ` +
    `target_if_microseconds=${
      result.targetMs === null ? "?" : result.targetMs * 1000
    } ` +
    `stop_arg=0x${result.stopArg.toString(16)} ` +
    `stop_ms=${result.stopMs === null ? "?" : result.stopMs} ` +
    `start_ms=${result.startMs === null ? "?" : result.startMs} ` +
    `audio_seek_branch=${result.branch === null ? "?" : result.branch} ` +
    `voice_ret_untrusted=${
      result.voiceReturn === null ? "?" : result.voiceReturn
    } ` +
    `pitch_ok=${result.pitch === null ? "?" : result.pitch.ok ? 1 : 0} ` +
    `pitch_reason=${result.pitch === null ? "?" : result.pitch.reason} ` +
    `before=[${audioSeekSnapshotDetail(result.before)}] ` +
    `after_stop=[${audioSeekSnapshotDetail(result.afterStop)}] ` +
    `after_start=[${audioSeekSnapshotDetail(result.afterStart)}] ` +
    `after=[${audioSeekSnapshotDetail(result.after)}]` +
    `${result.error === null ? "" : ` error=${result.error}`}`
  );
}

/* ---------------------------------------------------------------- *
 * Gate readiness
 * ---------------------------------------------------------------- */

function gateFresh(now) {
  return lastSceneObject !== null && now - lastSceneAtMs <= GATE_FRESH_MS;
}

function gateDetail(now) {
  return (
    `scene_object=${pointerOrQuestion(lastSceneObject)} ` +
    `scene_age_ms=${lastSceneAtMs === 0 ? "?" : now - lastSceneAtMs} ` +
    `gate_fresh=${gateFresh(now)}`
  );
}

function pointerMapped(object) {
  if (object === null) {
    return false;
  }
  try {
    if (object.isNull()) {
      return false;
    }
    return Process.findRangeByAddress(object) !== null;
  } catch (_) {
    return false;
  }
}

/*
 * Liveness is measured from the chart time at +0x13c: it must have changed
 * within the last 500 ms of gate ticks on the same object. Menu and attract
 * scenes do not tick this thunk, and +0x13c is the only gameplay field that
 * advances reliably every frame.
 */
/*
 * v32: the per-frame liveness check used to build a fresh 7-field timeline
 * record (and keep the previous one) on every call. Only t13c is needed to
 * decide whether the chart clock advanced, so the hot path now returns that
 * single float; the full record is read only at the rare points that log it
 * (run start, pause diagnostics).
 */
function updateSceneLiveness(object, now) {
  let t13c = null;
  try {
    t13c = ptr(object).add(0x13c).readFloat();
  } catch (_) {
    return null;
  }
  if (!samePointer(sceneLiveness.object, object)) {
    sceneLiveness.object = object;
    sceneLiveness.lastT13c = t13c;
    sceneLiveness.lastAdvanceAtMs = now;
    return t13c;
  }
  if (sceneLiveness.lastT13c !== null && sceneLiveness.lastT13c !== t13c) {
    sceneLiveness.lastAdvanceAtMs = now;
  }
  sceneLiveness.lastT13c = t13c;
  return t13c;
}

function sceneIsAdvancing(object, now) {
  return (
    samePointer(sceneLiveness.object, object) &&
    now - sceneLiveness.lastAdvanceAtMs <= SCENE_LIVENESS_MAX_AGE_MS
  );
}

function pauseReadiness(object, now) {
  const reasons = [];
  if (!sessionActive) {
    reasons.push("session_inactive");
  } else if (!runActive) {
    reasons.push("run_inactive");
  }
  if (pauseActive) {
    reasons.push("already_paused");
  }
  if (object === null || object.isNull()) {
    reasons.push("null_scene_object");
  }
  if (object !== null && !object.isNull() && !pointerMapped(object)) {
    reasons.push("object_unmapped");
  }

  const timeline = readTimelineFields(object);
  if (timeline === null) {
    reasons.push("timeline_unreadable");
  } else if (!sceneIsAdvancing(object, now)) {
    reasons.push(
      `scene_not_advancing(advance_age_ms=${
        sceneLiveness.lastAdvanceAtMs === 0
          ? "?"
          : now - sceneLiveness.lastAdvanceAtMs
      })`,
    );
  }

  const stopwatch = readStopwatch(object);
  if (stopwatch === null) {
    reasons.push("stopwatch_unreadable");
  } else if (stopwatch.stopped !== 0) {
    reasons.push("stopwatch_stopped");
  }

  if (!musicReady()) {
    reasons.push("music_not_ready");
  }

  return {
    ok: reasons.length === 0,
    reasons,
    timeline,
    stopwatch,
  };
}

function resetResumeDiagnostics() {
  resumeElapsedBeforeAdjust = null;
  resumeElapsedAfterAdjust = null;
  resumeBaseBeforeAdjust = null;
  resumeBaseAfterAdjust = null;
}

/*
 * Busy-wait on the caller's thread. Used once per pause, while the scene is
 * already frozen, so the 14 ms stall costs nothing visible; it only keeps the
 * gate callback alive until ADX2 has applied the pause.
 */
function spinWaitMs(ms) {
  const until = Date.now() + ms;
  let iterations = 0;
  while (Date.now() < until && iterations < 2000000) {
    iterations += 1;
  }
  return { iterations, capped: Date.now() < until };
}

/*
 * Sample the scene Stopwatch after the ADX2 pause call.
 *
 * The first read is taken immediately, the second after the measured
 * 13..15 ms audio-pause latency. The second (settled) read is the anchor the
 * resume compensation uses, because that is the clock position the audio
 * stream actually stopped at. Both reads and the wall gap between them are
 * logged so the next capture can confirm the wait is landing in range.
 */
function samplePauseAnchor(object) {
  const samples = [];
  for (let index = 0; index < PAUSE_ANCHOR_READS; index += 1) {
    let spin = null;
    if (index > 0 && PAUSE_ANCHOR_SETTLE_MS > 0) {
      spin = spinWaitMs(PAUSE_ANCHOR_SETTLE_MS);
    }
    const wallBefore = Date.now();
    const value = elapsedNow(object);
    const wallAfter = Date.now();
    samples.push({
      value,
      atMs: wallAfter,
      wallMs: wallAfter - wallBefore,
      spin,
    });
    if (value === null) {
      break;
    }
  }
  let settled = null;
  let settledWallMs = 0;
  for (let index = samples.length - 1; index >= 0; index -= 1) {
    if (samples[index].value !== null) {
      settled = samples[index].value;
      settledWallMs = samples[index].wallMs;
      break;
    }
  }
  const first = samples.length > 0 ? samples[0].value : null;
  const wallGap =
    samples.length < 2 ? null : samples[1].atMs - samples[0].atMs;
  return {
    samples,
    first,
    settled,
    settledWallMs,
    wallGap,
    gap:
      first === null || settled === null ? null : settled - first,
    readText: samples
      .map(
        (sample, index) =>
          `r${index + 1}=${sample.value === null ? "?" : sample.value}` +
          `(read=${sample.wallMs}ms,at=${sample.atMs}` +
          `${
            sample.spin === null
              ? ""
              : `,spin=${sample.spin.iterations}${
                  sample.spin.capped ? ",capped" : ""
                }`
          })`,
      )
      .join(","),
    spinCapped: samples.some(
      (sample) => sample.spin !== null && sample.spin.capped,
    ),
  };
}

/*
 * Measure the real ADX2 stop instead of assuming it.
 *
 * v17 waits a fixed 14 ms and treats that clock value as the pause anchor.
 * This poll keeps reading the raw playback counter until it has not moved for
 * AUDIO_STOP_STABLE_READS consecutive reads (or the budget expires). The last
 * stable value is the audio position where the stream really stopped, so the
 * caller can convert (stop_raw - raw_before_call) into real audio travel and
 * add it to the Stopwatch value sampled at the same instant.
 *
 * The Stopwatch is read alongside every counter read so the log can also show
 * how long the stream kept running after the pause call (poll started well
 * after the 14 ms settle, so the elapsed value alone is NOT the stop time;
 * only the raw delta is used for the anchor).
 */
function pollAudioStop(object, startRaw, maxMs) {
  if (startRaw === null) {
    return {
      ok: false,
      reason: "no_start_sample",
      reads: 0,
      moved: false,
      stopWallMs: 0,
      stopRaw: null,
      stopRawText: "?",
      stopElapsed: null,
      settleMs: null,
    };
  }
  const beginWall = Date.now();
  const samples = [];
  let stable = 0;
  let moved = false;
  let readFailures = 0;
  while (Date.now() - beginWall < maxMs) {
    const rawSample = readAudioRaw();
    const elapsed = rawSample === null ? null : elapsedNow(object);
    if (rawSample === null || elapsed === null) {
      readFailures += 1;
      if (readFailures >= 3) {
        break;
      }
    } else {
      const previous =
        samples.length === 0 ? null : samples[samples.length - 1];
      if (previous !== null && rawSample.raw === previous.raw) {
        stable += 1;
      } else {
        if (previous !== null) {
          moved = true;
        }
        stable = 0;
      }
      samples.push({
        raw: rawSample.raw,
        rawText: rawSample.rawText,
        elapsed,
        atMs: Date.now(),
      });
      if (stable >= AUDIO_STOP_STABLE_READS) {
        const first = samples[samples.length - 1 - stable];
        const last = samples[samples.length - 1];
        if (last.elapsed - first.elapsed >= AUDIO_STOP_STABLE_SPAN_MS) {
          break;
        }
      }
    }
    spinWaitMs(AUDIO_STOP_POLL_STEP_MS);
  }
  if (samples.length === 0) {
    return {
      ok: false,
      reason: readFailures > 0 ? "read_failed" : "no_samples",
      reads: 0,
      moved: false,
      stopWallMs: Date.now() - beginWall,
      stopRaw: null,
      stopRawText: "?",
      stopElapsed: null,
      settleMs: null,
    };
  }
  const last = samples[samples.length - 1];
  let runStart = samples.length - 1;
  while (runStart > 0 && samples[runStart - 1].raw === last.raw) {
    runStart -= 1;
  }
  const frozenReads = samples.length - runStart;
  const frozenSpanMs = last.elapsed - samples[runStart].elapsed;
  const ok =
    frozenReads > AUDIO_STOP_STABLE_READS &&
    frozenSpanMs >= AUDIO_STOP_STABLE_SPAN_MS;
  return {
    ok,
    reason: ok ? "frozen" : "timeout",
    reads: samples.length,
    moved,
    stopWallMs: Date.now() - beginWall,
    stopRaw: last.raw,
    stopRawText: last.rawText,
    stopElapsed: samples[runStart].elapsed,
    settleMs: frozenSpanMs,
  };
}

/* ---------------------------------------------------------------- *
 * Pause / resume, always executed on the game thread from the gate
 * ---------------------------------------------------------------- */

/*
 * v22 direct millisecond probe. Reads the playback handle at
 * musicObject+0xbc and passes it to the game's own FUN_0132ce48 wrapper.
 * Read-only and called only from the game thread (scene gate / pause path).
 *
 * The returned handle and value are recorded per pause; the pause/resume
 * math never reads them.
 */
function readMsProbe(tag) {
  const probe = {
    tag,
    atMs: Date.now(),
    handle: null,
    ms: null,
    reason: null,
  };
  if (musicObject === null || !pointerMapped(musicObject)) {
    probe.reason = "no_music_object";
    counters.msProbeFailures += 1;
    return probe;
  }
  const handle = readU32Safe(musicObject.add(0xbc));
  probe.handle = handle;
  if (handle === null) {
    probe.reason = "handle_unreadable";
    counters.msProbeFailures += 1;
    return probe;
  }
  if (handle === 0xffffffff) {
    probe.reason = "handle_minus_one";
    counters.msProbeFailures += 1;
    return probe;
  }
  msProbeInCall = true;
  try {
    probe.ms = callMsWrapper(handle) >>> 0;
    counters.msProbeCalls += 1;
  } catch (error) {
    probe.reason = `call_error:${String(error)}`;
    counters.msProbeFailures += 1;
  } finally {
    msProbeInCall = false;
  }
  return probe;
}

function msProbeDetail(probe) {
  if (probe === null) {
    return "ms_probe=unreadable";
  }
  return (
    `ms_probe_tag=${probe.tag} ` +
    `ms_handle=${probe.handle === null ? "?" : probe.handle} ` +
    `ms_value=${probe.ms === null ? "?" : probe.ms}` +
    `${
      probe.reason === null ? "" : ` ms_reason=${probe.reason}`
    }`
  );
}

function beginPauseOnThread(object, now) {
  const ready = pauseReadiness(object, now);
  if (!ready.ok) {
    counters.pauseRejected += 1;
    appendLog(
      "f8_ignored",
      `reason=${ready.reasons.join(",")} ` +
        `object=${pointerOrQuestion(object)} ` +
        `${timelineDetail(ready.timeline)} ` +
        `${stopwatchDetail(ready.stopwatch)} ` +
        `${musicStateDetail(readMusicState(musicObject))} ` +
        `music_age_ms=${musicObjectLearnedAtMs === 0 ? "?" : now - musicObjectLearnedAtMs} ` +
        `${gateDetail(now)} ${countersDetail()} ${foregroundDetail()}`,
    );
    return false;
  }

  const stopwatchBefore = ready.stopwatch;
  const timelineBefore = ready.timeline;
  /*
   * Position just before the pause call, so audio_stop_delta_ms covers the
   * whole call + settle window instead of starting after the call returned.
   * The Stopwatch is read at the same instant: the measured anchor is this
   * value plus the audio travel that follows, which already includes the gap
   * between the last forwarded frame and this gate tick.
   */
  const audioBeforePauseCall = takeAudioSample(object);
  const elapsedBeforePauseCall = elapsedNow(object);
  /*
   * v22 diagnostic: direct ms probe while both clocks are still running.
   * Log-only; the value does not feed any pause computation.
   */
  const msBeforePauseCall = readMsProbe("before_pause_call");
  /*
   * Offset between the scene Stopwatch and the audio counter while both are
   * still running. The resume sync gate restores exactly this offset, so it
   * never depends on how late the stream stopped or restarted.
   */
  const sceneMinusAudioAtCallMs =
    elapsedBeforePauseCall === null || audioBeforePauseCall.audioMs === null
      ? null
      : elapsedBeforePauseCall - audioBeforePauseCall.audioMs;
  const musicResult = callMusicPause(1);
  const musicConfirmed =
    musicResult.after !== null && musicResult.after.paused === 1;
  /*
   * First audio sample right after the pause call. The next one is taken
   * after the settle wait; their difference is the real ADX2 stop latency,
   * which is the value the 14 ms anchor assumption needs to match.
   */
  const audioAtPauseCall = takeAudioSample(object);

  if (!musicResult.ok || !musicConfirmed) {
    appendLog(
      "f8_pause_aborted",
      `reason=music_pause_not_confirmed ` +
        `object=${pointerOrQuestion(object)} ` +
        `before=${musicStateDetail(musicResult.before)} ` +
        `after=${musicStateDetail(musicResult.after)} ` +
        `${timelineDetail(timelineBefore)} ${countersDetail()} ` +
        foregroundDetail(),
    );
    if (musicResult.ok) {
      callMusicPause(0);
    }
    counters.pauseRejected += 1;
    return false;
  }

  const anchor = samplePauseAnchor(object);
  const audioAtAnchor = takeAudioSample(object);
  const msAtAnchor = readMsProbe("at_anchor");
  const audioStopDeltaMs =
    audioBeforePauseCall.audioMs !== null && audioAtAnchor.audioMs !== null
      ? audioAtAnchor.audioMs - audioBeforePauseCall.audioMs
      : null;
  /*
   * How far the game's own millisecond value moved between the frame where
   * the pause was requested and the settled anchor. This is the number the
   * v23 anchor math would need; v22 only records it.
   */
  const msStopDelta =
    msBeforePauseCall.ms === null || msAtAnchor.ms === null
      ? null
      : msAtAnchor.ms - msBeforePauseCall.ms;
  if (anchor.settled === null) {
    callMusicPause(0);
    appendLog(
      "f8_pause_aborted",
      `reason=stopwatch_elapsed_unreadable ` +
        `object=${pointerOrQuestion(object)} read=${anchor.readText} ` +
        `${countersDetail()}`,
    );
    counters.pauseRejected += 1;
    return false;
  }

  pausedObject = object;
  pausedSceneObject = object;
  pauseActive = true;
  pausedAtMs = now;
  pauseFirstElapsed = anchor.first;
  pauseAnchorWallGapMs =
    anchor.wallGap === null ? 0 : Math.max(0, anchor.wallGap);
  /*
   * Wait until the counter really stops. Only the final raw value is used: the
   * poll starts after the 14 ms settle read, so its Stopwatch value is later
   * than the stop and is logged as a reference only.
   */
  const stopPoll = pollAudioStop(
    object,
    audioBeforePauseCall.raw,
    AUDIO_STOP_POLL_MS,
  );
  const elapsedAtAudioStop = stopPoll.ok ? elapsedNow(object) : null;
  const audioAtStopConfirmed = stopPoll.ok ? takeAudioSample(object) : null;
  const audioStopTotalMs =
    audioAtStopConfirmed === null ||
    audioAtStopConfirmed.audioMs === null ||
    audioBeforePauseCall.audioMs === null
      ? null
      : audioAtStopConfirmed.audioMs - audioBeforePauseCall.audioMs;
  /*
   * The physically measured anchor. audioStopTotalMs is how far the stream
   * advanced after the sample above, so adding it to the Stopwatch value
   * sampled at that same moment gives the clock position the chart must
   * resume from to keep the pre-pause phase.
   */
  const anchorMeasuredElapsed =
    elapsedBeforePauseCall === null || audioStopTotalMs === null
      ? null
      : elapsedBeforePauseCall + audioStopTotalMs;
  const anchorV17Elapsed = anchor.settled;
  const anchorMeasuredDeltaMs =
    anchorMeasuredElapsed === null || anchorV17Elapsed === null
      ? null
      : anchorMeasuredElapsed - anchorV17Elapsed;
  /*
   * Use the measured anchor when it is available and inside a sane window
   * around the settled read (a gross mismatch means the counter or the unit
   * estimate is wrong, and the v17 value is the safer fallback).
   */
  const measuredAnchorUsable =
    anchorMeasuredElapsed !== null &&
    anchorMeasuredDeltaMs !== null &&
    Math.abs(anchorMeasuredDeltaMs) <= 60;
  pauseStartElapsed = measuredAnchorUsable
    ? anchorMeasuredElapsed + PAUSE_ANCHOR_EXTRA_MS
    : anchorV17Elapsed + PAUSE_ANCHOR_EXTRA_MS;
  const anchorPollErrorMs =
    elapsedAtAudioStop === null ? null : elapsedAtAudioStop - pauseStartElapsed;
  const audioStopReference =
    audioAtStopConfirmed !== null ? audioAtStopConfirmed : audioAtAnchor;
  audioPhase.pauseIndex += 1;
  audioPhase.lastPauseSampleAtMs = 0;
  audioPhase.tracePrev = null;
  /*
   * Baseline for the net per-pause drift: the phase right before the pause
   * call, while the audio was still running. After the resume the chart must
   * return to this phase; any difference is the accumulated error.
   */
  audioPhase.pausePhaseAtCallS = audioBeforePauseCall.phaseS;
  audioPhase.pausePhaseBeforeS = audioAtAnchor.phaseS;
  audioPhase.pauseAudioStopDeltaMs = audioStopDeltaMs;
  audioPhase.pauseAudioMsAtAnchor = audioStopReference.audioMs;
  audioPhase.pauseElapsedAtAnchor = pauseStartElapsed;
  audioPhase.pauseAnchorSource = measuredAnchorUsable ? "measured" : "v17";
  audioPhase.pauseAnchorMeasuredDeltaMs = anchorMeasuredDeltaMs;
  audioPhase.pauseElapsedMinusAudioMs =
    audioStopReference.audioMs === null
      ? null
      : pauseStartElapsed - audioStopReference.audioMs;
  audioPhase.pauseSceneMinusAudioAtCallMs = sceneMinusAudioAtCallMs;
  audioPhase.pauseMsBeforeCall = msBeforePauseCall.ms;
  audioPhase.pauseMsAtAnchor = msAtAnchor.ms;
  audioPhase.pauseMsStopDelta = msStopDelta;
  audioPhase.pauseMsFirstPausedFrame = null;
  audioPhase.pauseMsFrozenAtResume = null;
  audioPhase.pauseMsAfterResume = null;
  audioPhase.pauseMsResumeDelta = null;
  pauseFrameAnchorElapsed = null;
  pauseFrameAnchorAtMs = 0;
  pauseTimelineStart = timelineBefore;
  /*
   * Any use of the training functions voids this run's score, so the flag is
   * raised here rather than at each individual function.
   */
  runTrainingUsed = true;
  runTrainingArmed = true;
  foreignAbortLogged = false;
  bodyGateLogged = false;
  pauseDriftLogged = false;
  pauseStalledLogged = false;
  resetResumeDiagnostics();

  appendLog(
    "f8_pause",
    `mode=scene_gate_thunk ` +
      `pause_index=${audioPhase.pauseIndex} ` +
      `object=${pointerOrQuestion(object)} ` +
      `music_object=${pointerOrQuestion(musicObject)} ` +
      `${musicSeekBlockDetail(readMusicSeekBlock(musicObject))} ` +
      `${timelineDetail(timelineBefore)} ` +
      `${stopwatchDetail(stopwatchBefore)} ` +
      `anchor_reads=${anchor.readText} ` +
      `anchor_first=${anchor.first === null ? "?" : anchor.first} ` +
      `anchor_settled=${anchor.settled} ` +
      `anchor_gap_ms=${anchor.gap === null ? "?" : anchor.gap} ` +
      `anchor_wall_gap_ms=${
        anchor.wallGap === null ? "?" : anchor.wallGap
      } ` +
      `anchor_settle_ms=${PAUSE_ANCHOR_SETTLE_MS} ` +
      `anchor_spin_capped=${anchor.spinCapped} ` +
      `anchor_extra_ms=${PAUSE_ANCHOR_EXTRA_MS} ` +
      `elapsed_at_pause=${pauseStartElapsed} ` +
      `audio_before_pause_call=[${audioSampleDetail(audioBeforePauseCall)}] ` +
      `audio_at_pause_call=[${audioSampleDetail(audioAtPauseCall)}] ` +
      `audio_at_anchor=[${audioSampleDetail(audioAtAnchor)}] ` +
      `audio_stop_delta_ms=${
        audioStopDeltaMs === null ? "?" : formatNumber(audioStopDeltaMs)
      } ` +
      `audio_stop_poll_ok=${stopPoll.ok} ` +
      `audio_stop_poll_reason=${stopPoll.reason} ` +
      `audio_stop_poll_reads=${stopPoll.reads} ` +
      `audio_stop_poll_moved=${stopPoll.moved} ` +
      `audio_stop_poll_ms=${stopPoll.stopWallMs} ` +
      `audio_stop_poll_raw=${stopPoll.stopRawText} ` +
      `audio_stop_poll_settle_ms=${
        stopPoll.settleMs === null ? "?" : formatNumber(stopPoll.settleMs)
      } ` +
      `audio_stop_total_ms=${
        audioStopTotalMs === null ? "?" : formatNumber(audioStopTotalMs)
      } ` +
      `anchor_source=${measuredAnchorUsable ? "measured" : "v17"} ` +
      `anchor_v17_elapsed=${anchorV17Elapsed} ` +
      `music_ms_before=[${msProbeDetail(msBeforePauseCall)}] ` +
      `music_ms_at_anchor=[${msProbeDetail(msAtAnchor)}] ` +
      `music_ms_stop_delta=${msStopDelta === null ? "?" : msStopDelta} ` +
      `anchor_measured_elapsed=${
        anchorMeasuredElapsed === null
          ? "?"
          : formatNumber(anchorMeasuredElapsed)
      } ` +
      `anchor_measured_delta_ms=${
        anchorMeasuredDeltaMs === null
          ? "?"
          : formatNumber(anchorMeasuredDeltaMs)
      } ` +
      `elapsed_at_audio_stop=${
        elapsedAtAudioStop === null ? "?" : elapsedAtAudioStop
      } ` +
      `anchor_poll_error_ms=${
        anchorPollErrorMs === null ? "?" : formatNumber(anchorPollErrorMs)
      } ` +
      `elapsed_minus_audio_ms=${
        audioPhase.pauseElapsedMinusAudioMs === null
          ? "?"
          : formatNumber(audioPhase.pauseElapsedMinusAudioMs)
      } ` +
      `scene_minus_audio_call_ms=${
        sceneMinusAudioAtCallMs === null
          ? "?"
          : formatNumber(sceneMinusAudioAtCallMs)
      } ` +
      `clock_leave_age_ms=${
        lastClockLeaveWallMs === 0 ? "?" : now - lastClockLeaveWallMs
      } ` +
      `clock_leave_scene=${
        lastClockLeaveScene === null
          ? "?"
          : formatNumber(lastClockLeaveScene)
      } ` +
      `clock_leave_t13c=${
        lastClockLeaveT13c === null
          ? "?"
          : formatNumber(lastClockLeaveT13c)
      } ` +
      `before=${musicStateDetail(musicResult.before)} ` +
      `after=${musicStateDetail(musicResult.after)} ` +
      `${observationDetail(object)} ` +
      `${gateDetail(now)} ${countersDetail()} ${foregroundDetail()}`,
  );
  return true;
}

/*
 * Make elapsedNow() read targetMs by shifting the Stopwatch base.
 *
 * The field at stopwatch+0x0c is the start timestamp, not an elapsed value:
 * elapsed = now - base (the pause path also ADDS the pause duration to it to
 * pull the elapsed value back to the anchor). So moving elapsed up by d means
 * subtracting d from base.
 */
function adjustElapsedTo(object, targetMs) {
  const stopwatch = readStopwatch(object);
  if (stopwatch === null || stopwatch.stopped !== 0) {
    counters.resumeSyncAdjustFailures += 1;
    return { ok: false, reason: "stopwatch_unreadable_or_stopped" };
  }
  const current = elapsedNow(object);
  if (current === null) {
    counters.resumeSyncAdjustFailures += 1;
    return { ok: false, reason: "elapsed_unreadable" };
  }
  const delta = Math.round(targetMs - current);
  if (delta === 0) {
    return { ok: true, delta: 0, current, base: stopwatch.base };
  }
  const newBase = (stopwatch.base - delta) >>> 0;
  try {
    stopwatch.pointer.add(0x0c).writeU32(newBase);
  } catch (error) {
    counters.resumeSyncAdjustFailures += 1;
    return { ok: false, reason: `write_error:${String(error)}` };
  }
  counters.resumeSyncAdjustments += 1;
  return { ok: true, delta, current, base: stopwatch.base, newBase };
}

/*
 * Arm the audio-slaved resume gate. audioHold is the frozen stream sample
 * taken while the music was still paused, so it is the exact position the
 * stream will restart from. offsetMs is the scene-audio offset sampled just
 * before FUN_0132f5a1(1), while both clocks were still running.
 */
function armResumeSync(object, audioHold, now) {
  resumeSync = null;
  lastAudioPositionCache = null;
  const offsetMs = audioPhase.pauseSceneMinusAudioAtCallMs;
  if (!sessionActive || !runActive) {
    return;
  }
  if (
    audioHold === null ||
    audioHold.raw === null ||
    audioHold.audioMs === null ||
    pauseStartElapsed === null ||
    offsetMs === null
  ) {
    appendLog(
      "resume_sync_skipped",
      `reason=missing_measurement object=${pointerOrQuestion(object)} ` +
        `offset_ms=${offsetMs === null ? "?" : formatNumber(offsetMs)} ` +
        `audio_hold=[${audioSampleDetail(audioHold)}] ` +
        `anchor=${pauseStartElapsed === null ? "?" : pauseStartElapsed}`,
    );
    return;
  }
  const holdVsAnchorMs =
    audioPhase.pauseAudioMsAtAnchor === null
      ? null
      : audioHold.audioMs - audioPhase.pauseAudioMsAtAnchor;
  if (
    holdVsAnchorMs !== null &&
    Math.abs(holdVsAnchorMs) > RESUME_SYNC_HOLD_TOLERANCE_MS
  ) {
    appendLog(
      "resume_sync_skipped",
      `reason=audio_moved_during_pause ` +
        `audio_hold_vs_anchor_ms=${formatNumber(holdVsAnchorMs)} ` +
        `object=${pointerOrQuestion(object)}`,
    );
    return;
  }
  resumeSync = {
    object,
    offsetMs,
    holdTargetMs: pauseStartElapsed,
    frozenRaw: audioHold.raw,
    frozenAudioMs: audioHold.audioMs,
    armedAtMs: now,
    frames: 0,
  };
  appendLog(
    "resume_sync_armed",
    `object=${pointerOrQuestion(object)} ` +
      `anchor_ms=${pauseStartElapsed} ` +
      `offset_ms=${formatNumber(offsetMs)} ` +
      `frozen_raw=${audioHold.rawText} ` +
      `frozen_audio_ms=${formatNumber(audioHold.audioMs)} ` +
      `hold_vs_anchor_ms=${
        holdVsAnchorMs === null ? "?" : formatNumber(holdVsAnchorMs)
      }`,
  );
}

/*
 * Resume sync gate, called every scene tick. Returns true while the frame is
 * being held (the caller must return without forwarding), false once the
 * gate released and the frame may be forwarded.
 *
 * While the raw counter has not moved, the Stopwatch is pinned to the pause
 * anchor and the scene update is skipped, exactly like a paused frame. On the
 * first frame where the counter moved, the Stopwatch is set to
 *   audio_ms_now + offset_ms
 * which reproduces the pre-pause scene-audio offset exactly.
 */
function resumeSyncTick(object, now) {
  if (resumeSync === null || pauseActive) {
    return false;
  }
  const sync = resumeSync;
  if (!samePointer(object, sync.object)) {
    resumeSync = null;
  lastAudioPositionCache = null;
    counters.resumeSyncFallbacks += 1;
    appendLog(
      "resume_sync_release",
      `reason=object_switch object=${pointerOrQuestion(object)} ` +
        `expected=${pointerOrQuestion(sync.object)} ` +
        `hold_frames=${sync.frames}`,
    );
    return false;
  }
  sync.frames += 1;
  const rawSample = readAudioRaw();
  const audioMsNow =
    rawSample === null || audioPhase.unitsPerSecond === null
      ? null
      : (Number(rawSample.raw) * 1000) / audioPhase.unitsPerSecond;
  const advanceMs =
    audioMsNow === null ? null : audioMsNow - sync.frozenAudioMs;
  const ageMs = now - sync.armedAtMs;
  const started = advanceMs !== null && advanceMs >= RESUME_SYNC_MIN_AUDIO_MS;
  const timedOut = ageMs >= RESUME_SYNC_MAX_HOLD_MS;
  if (!started && !timedOut && !pauseRequested) {
    const hold = adjustElapsedTo(object, sync.holdTargetMs);
    counters.resumeSyncHolds += 1;
    counters.sceneSkipped += 1;
    if (sync.frames === 1) {
      appendLog(
        "resume_sync_hold",
        `object=${pointerOrQuestion(object)} ` +
          `anchor_ms=${sync.holdTargetMs} ` +
          `audio_advance_ms=${
            advanceMs === null ? "?" : formatNumber(advanceMs)
          } ` +
          `adjust_ok=${hold.ok} adjust_delta=${hold.ok ? hold.delta : "?"} ` +
          `raw=${rawSample === null ? "?" : rawSample.rawText}`,
      );
    }
    return true;
  }
  /*
   * Release. Accept only a small, non-negative advance: a bigger jump means
   * the counter is not the paused stream (handle switched, track ended), and
   * the pause anchor is the safer value in that case.
   */
  let usedAudio = false;
  let targetMs = sync.holdTargetMs;
  if (
    advanceMs !== null &&
    advanceMs >= 0 &&
    advanceMs <= RESUME_SYNC_MAX_ACCEPTED_MS
  ) {
    targetMs = audioMsNow + sync.offsetMs;
    usedAudio = true;
  }
  const adjust = adjustElapsedTo(object, targetMs);
  counters.resumeSyncReleases += 1;
  audioPhase.pauseSyncHoldFrames = sync.frames;
  audioPhase.pauseSyncCorrectionMs = targetMs - sync.holdTargetMs;
  if (!usedAudio) {
    counters.resumeSyncFallbacks += 1;
  }
  appendLog(
    "resume_sync_release",
    `reason=${
      started ? "audio_started" : timedOut ? "timeout" : "pause_request"
    } ` +
      `object=${pointerOrQuestion(object)} ` +
      `hold_frames=${sync.frames} hold_ms=${ageMs} ` +
      `audio_advance_ms=${
        advanceMs === null ? "?" : formatNumber(advanceMs)
      } ` +
      `used_audio=${usedAudio} ` +
      `target_ms=${formatNumber(targetMs)} ` +
      `anchor_ms=${sync.holdTargetMs} ` +
      `correction_vs_anchor_ms=${formatNumber(
        targetMs - sync.holdTargetMs,
      )} ` +
      `offset_ms=${formatNumber(sync.offsetMs)} ` +
      `adjust_ok=${adjust.ok} adjust_delta=${
        adjust.ok ? adjust.delta : "?"
      } ` +
      `raw=${rawSample === null ? "?" : rawSample.rawText} ` +
      `${countersDetail()}`,
  );
  resumeSync = null;
  lastAudioPositionCache = null;
  return false;
}

function endPauseOnThread(now, reason) {
  resumeInProgress = true;
  try {
    return endPauseBody(now, reason);
  } finally {
    resumeInProgress = false;
    /* v32: restart the frame-gap baseline after the pause, no fake spike. */
    lastClockLeaveWallMs = 0;
  }
}

function endPauseBody(now, reason) {
  if (!pauseActive) {
    return false;
  }

  const object = pausedObject;
  const wallPauseMs = now - pausedAtMs;
  /*
   * Clearing pauseActive first means the observers below (and any game
   * function called by the compensation itself) no longer report foreign
   * progress while the resume sequence writes state.
   */
  pauseActive = false;
  const stopwatchBefore = readStopwatch(object);
  const elapsedBefore = elapsedNow(object);
  const timelineBefore = readTimelineFields(object);
  const obsBefore = observationDetail(object);
  /*
   * Audio is still paused here, so this sample is the frozen stream
   * position. It is compared with the pause anchor and with the value read
   * right after the resume call to prove the stream really stopped.
   */
  const audioHold = takeAudioSample(object);
  const msFrozenAtResume = readMsProbe("frozen_at_resume");
  const elapsedMinusAudioHold =
    audioHold.audioMs === null || elapsedBefore === null
      ? null
      : elapsedBefore - audioHold.audioMs;

  let elapsedDelta = Math.max(0, wallPauseMs);
  if (elapsedBefore !== null && pauseStartElapsed !== null) {
    elapsedDelta = elapsedBefore - pauseStartElapsed;
    if (elapsedDelta < 0 || elapsedDelta > 600000) {
      appendLog(
        "resume_clock_anomaly",
        `reason=stopwatch_delta_out_of_range ` +
          `elapsed_before=${elapsedBefore} ` +
          `pause_start_elapsed=${pauseStartElapsed} ` +
          `pause_first_elapsed=${
            pauseFirstElapsed === null ? "?" : pauseFirstElapsed
          } ` +
          `frame_anchor_elapsed=${
            pauseFrameAnchorElapsed === null ? "?" : pauseFrameAnchorElapsed
          } ` +
          `delta=${elapsedDelta} fallback_ms=${wallPauseMs}`,
      );
      elapsedDelta = Math.max(0, wallPauseMs);
    }
  } else {
    counters.stopwatchAdjustmentFailures += 1;
    appendLog(
      "resume_clock_anomaly",
      `reason=stopwatch_unreadable_at_resume ` +
        `${stopwatchDetail(stopwatchBefore)} ` +
        `elapsed_before=${elapsedBefore === null ? "?" : elapsedBefore} ` +
        `fallback_ms=${wallPauseMs}`,
    );
  }

  const objectMapped = pointerMapped(object);
  /*
   * The reads and bookkeeping above cost a few ms of real time, and the
   * Stopwatch keeps running through them. Re-read the clock immediately
   * before the base write so the resumed timeline starts exactly at the
   * anchor instead of anchor + handler time.
   */
  let deltaToWrite = elapsedDelta;
  let elapsedAtWrite = null;
  if (objectMapped && pauseStartElapsed !== null) {
    elapsedAtWrite = elapsedNow(object);
    if (elapsedAtWrite !== null) {
      const candidate = elapsedAtWrite - pauseStartElapsed;
      if (candidate >= 0 && candidate <= 600000) {
        deltaToWrite = candidate;
      }
    }
  }

  /*
   * v37: fold the queued seek into the same single base write. The queue is
   * kept in CHART milliseconds (+ = forward, v36 proved the base direction
   * was inverted), and the base is a start timestamp, so the write is
   * `baseDelta = -chartDelta`. The pause part of the sum is unchanged.
   */
  const seekRequestedMs = pendingSeekMs;
  const seekPresses = pendingSeekPresses;
  const chartBeforeSeek = readSceneClock();
  pendingSeekMs = 0;
  pendingSeekPresses = 0;
  let seekChartMs = seekRequestedMs;
  let seekClamped = false;
  let seekChartTargetS = null;
  if (seekChartMs !== 0 && chartBeforeSeek !== null) {
    /*
     * Keep the target inside the chart. Rewinding past 0 would hand the
     * note manager a negative clock; 100 ms of margin stays in the pre-roll
     * area. Forward seeks are not clamped here: the game itself defines the
     * end of the chart, and the user can always rewind.
     */
    const chartBeforeMs = (chartBeforeSeek * 1000) / 60;
    const minChartMs = -Math.max(0, chartBeforeMs - 100);
    if (seekChartMs < minChartMs) {
      seekChartMs = minChartMs;
      seekClamped = true;
    }
  }
  if (seekRequestedMs !== 0) {
    const baseDeltaMs = -seekChartMs;
    deltaToWrite += baseDeltaMs;
    const chartTargetS =
      chartBeforeSeek === null
        ? null
        : chartBeforeSeek / 60 + seekChartMs / 1000;
    seekChartTargetS = chartTargetS;
    if (seekChartMs !== 0 && chartTargetS !== null) {
      lastSeekTargetS = chartTargetS;
      lastSeekAppliedMs = now;
      seekRunResyncPending = true;
    }
    appendLog(
      "seek_applied",
      `direction=${seekChartMs > 0 ? "forward" : seekChartMs < 0 ? "backward" : "none"} ` +
        `chart_delta_ms=${seekChartMs} requested_ms=${seekRequestedMs} ` +
        `base_delta_ms=${baseDeltaMs} presses=${seekPresses} ` +
        `clamped=${seekClamped} ` +
        `object=${pointerOrQuestion(object)} ` +
        `pause_elapsed_ms=${elapsedDelta} ` +
        `elapsed_at_write=${elapsedAtWrite === null ? "?" : elapsedAtWrite} ` +
        `delta_to_write=${deltaToWrite} ` +
        `chart_before_s=${chartBeforeSeek === null ? "?" : formatNumber(chartBeforeSeek / 60)} ` +
        `chart_target_s=${chartTargetS === null ? "?" : formatNumber(chartTargetS)} ` +
        `${stopwatchDetail(stopwatchBefore)}`,
    );
  }

  let stopwatchCompensated = false;
  if (!objectMapped) {
    counters.stopwatchAdjustmentFailures += 1;
    appendLog(
      "resume_object_unmapped",
      `object=${pointerOrQuestion(object)} reason=skip_compensation ` +
        `${stopwatchDetail(stopwatchBefore)} ${timelineDetail(timelineBefore)} ` +
        `pause_ms=${wallPauseMs} ${countersDetail()}`,
    );
  } else if (stopwatchBefore !== null && stopwatchBefore.stopped === 0) {
    const newBase = (stopwatchBefore.base + deltaToWrite) >>> 0;
    try {
      stopwatchBefore.pointer.add(0x0c).writeU32(newBase);
      stopwatchCompensated = true;
      counters.stopwatchAdjustments += 1;
      resumeBaseBeforeAdjust = stopwatchBefore.base;
      resumeBaseAfterAdjust = newBase;
      resumeElapsedBeforeAdjust =
        elapsedAtWrite === null ? elapsedBefore : elapsedAtWrite;
    } catch (error) {
      counters.stopwatchAdjustmentFailures += 1;
      appendLog(
        "stopwatch_adjustment_failed",
        `reason=write_error object=${pointerOrQuestion(object)} ` +
          `${stopwatchDetail(stopwatchBefore)} ` +
        `elapsed_delta=${deltaToWrite} new_base=${newBase} ` +
          `error=${String(error)}`,
      );
    }
  } else {
    counters.stopwatchAdjustmentFailures += 1;
    appendLog(
      "stopwatch_adjustment_failed",
      `reason=unreadable_or_stopped object=${pointerOrQuestion(object)} ` +
        `${stopwatchDetail(stopwatchBefore)}`,
    );
  }

  const elapsedAfter = elapsedNow(object);
  const timelineAfter = readTimelineFields(object);
  resumeElapsedAfterAdjust = elapsedAfter;
  /*
   * What v16 would have subtracted, kept only for the log: the anchor that
   * was sampled once, before the clock settled.
   */
  const shadowOldDelta =
    elapsedBefore !== null && pauseFirstElapsed !== null
      ? elapsedBefore - pauseFirstElapsed
      : null;
  const anchorErrorAfter =
    elapsedAfter === null ? null : elapsedAfter - pauseStartElapsed;

  /*
   * v38: move the audio stream to the same chart time while music+0xa5 is
   * still set, so the fresh voice stays pending until callMusicPause(0)
   * below clears the pause flag and starts it. Runs after the Stopwatch
   * base write so the chart clock and the audio start share one target.
   */
  let audioSeek = null;
  if (seekRequestedMs !== 0 && seekChartMs !== 0) {
    if (seekChartTargetS === null) {
      counters.audioSeekSkips += 1;
      appendLog(
        "audio_seek_skipped",
        `reason=no_chart_target seek_chart_ms=${seekChartMs} ` +
          `music_object=${pointerOrQuestion(musicObject)}`,
      );
    } else if (musicObject === null || musicObject.isNull()) {
      counters.audioSeekSkips += 1;
      appendLog(
        "audio_seek_skipped",
        `reason=no_music_object seek_chart_ms=${seekChartMs} ` +
          `chart_target_s=${formatNumber(seekChartTargetS)}`,
      );
    } else {
      audioSeek = seekAudioToChartTarget(seekChartTargetS);
      if (audioSeek.ok) {
        counters.audioSeekApplies += 1;
      } else if (
        audioSeek.reason === "no_voices" ||
        audioSeek.reason === "music_not_paused" ||
        audioSeek.reason === "no_target"
      ) {
        counters.audioSeekSkips += 1;
      } else {
        counters.audioSeekFailures += 1;
      }
      appendLog(
        audioSeek.ok ? "audio_seek_applied" : "audio_seek_failed",
        `chart_target_s=${formatNumber(seekChartTargetS)} ` +
          `chart_delta_ms=${seekChartMs} ` +
          `object=${pointerOrQuestion(object)} ` +
          `music_object=${pointerOrQuestion(musicObject)} ` +
          `${audioSeekDetail(audioSeek)}`,
      );
    }
  }

  const musicResult = callMusicPause(0);
  const musicConfirmed =
    musicResult.after !== null && musicResult.after.paused === 0;
  const audioAtResume = takeAudioSample(object);
  const msAfterResume = readMsProbe("after_resume");
  const audioResumeDeltaMs =
    audioAtResume.audioMs !== null && audioHold.audioMs !== null
      ? audioAtResume.audioMs - audioHold.audioMs
      : null;
  const msResumeDelta =
    msFrozenAtResume.ms === null || msAfterResume.ms === null
      ? null
      : msAfterResume.ms - msFrozenAtResume.ms;
  /*
   * v38: first post-resume audio evidence. music_ms_* comes from the game's
   * own millisecond wrapper on the (possibly new) voice handle, audio_ms_*
   * from the raw counter divided by the measured unit rate, both absolute
   * stream positions. A working seek puts them near target_ms.
   */
  if (audioSeek !== null && audioSeek.ok) {
    appendLog(
      "audio_seek_after_resume",
      `target_ms=${audioSeek.targetMs === null ? "?" : audioSeek.targetMs} ` +
        `music_ms_after_resume=${
          msAfterResume.ms === null ? "?" : msAfterResume.ms
        } ` +
        `music_ms_minus_target=${
          msAfterResume.ms === null || audioSeek.targetMs === null
            ? "?"
            : msAfterResume.ms - audioSeek.targetMs
        } ` +
        `music_handle=${
          msAfterResume.handle === null ? "?" : msAfterResume.handle
        } ` +
        `audio_ms_after_resume=${
          audioAtResume.audioMs === null
            ? "?"
            : formatNumber(audioAtResume.audioMs)
        } ` +
        `audio_ms_minus_target=${
          audioAtResume.audioMs === null || audioSeek.targetMs === null
            ? "?"
            : formatNumber(audioAtResume.audioMs - audioSeek.targetMs)
        } ` +
        `audio_hold_ms=${
          audioHold.audioMs === null ? "?" : formatNumber(audioHold.audioMs)
        } ` +
        `audio_resume_delta_ms=${
          audioResumeDeltaMs === null
            ? "?"
            : formatNumber(audioResumeDeltaMs)
        } ` +
        `seek_u64=${
          audioSeek.after === null || audioSeek.after.seekU64 === null
            ? "?"
            : audioSeek.after.seekU64
        } ` +
        `audio_seek_branch=${
          audioSeek.branch === null ? "?" : audioSeek.branch
        } ` +
        `post_resume_voice=[${audioSeekSnapshotDetail(
          readAudioSeekSnapshot(musicObject),
        )}] ` +
        `${musicStateDetail(musicResult.after)}`,
    );
  }
  audioPhase.tracePrev = {
    sceneClock: audioAtResume.sceneClock,
    audioMs: audioAtResume.audioMs,
  };
  audioPhase.pauseAnchorErrorAfterMs = anchorErrorAfter;
  audioPhase.pauseAudioResumeDeltaMs = audioResumeDeltaMs;
  audioPhase.pausePhaseAfterResumeS = audioAtResume.phaseS;
  audioPhase.pauseAudioHoldVsAnchorMs =
    audioHold.audioMs === null || audioPhase.pauseAudioMsAtAnchor === null
      ? null
      : audioHold.audioMs - audioPhase.pauseAudioMsAtAnchor;
  audioPhase.pauseElapsedMinusAudioHoldMs = elapsedMinusAudioHold;
  audioPhase.pauseMsFrozenAtResume = msFrozenAtResume.ms;
  audioPhase.pauseMsAfterResume = msAfterResume.ms;
  audioPhase.pauseMsResumeDelta = msResumeDelta;
  const frameAnchorAgeMs =
    pauseFrameAnchorAtMs === 0 || pausedAtMs === 0
      ? null
      : pauseFrameAnchorAtMs - pausedAtMs;

  pauseActive = false;
  pausedAtMs = 0;
  pauseRequested = false;
  resumeRequested = false;
  resumeRequestReason = "";
  lastF8ActionMs = now;
  resumeTraceObject = object;
  resumeTraceRemaining = RESUME_TRACE_FRAMES;
  resumeTraceAnchorElapsed = pauseStartElapsed;
  resumeTracePauseElapsedMs = deltaToWrite;

  appendLog(
    musicResult.ok && musicConfirmed
      ? "f8_resume"
      : "f8_resume_music_not_confirmed",
    `reason=${reason} pause_ms=${wallPauseMs} pause_elapsed_ms=${deltaToWrite} ` +
      `seek_chart_ms=${seekChartMs} seek_requested_ms=${seekRequestedMs} ` +
      `seek_presses=${seekPresses} ` +
    `audio_seek=${
      audioSeek === null ? "none" : audioSeek.ok ? "ok" : "failed"
    } ` +
    `audio_seek_target_ms=${
      audioSeek === null || audioSeek.targetMs === null
        ? "?"
        : audioSeek.targetMs
    } ` +
    `audio_seek_reason=${audioSeek === null ? "none" : audioSeek.reason} ` +
      `chart_before_s=${
        chartBeforeSeek === null ? "?" : formatNumber(chartBeforeSeek / 60)
      } ` +
      `object=${pointerOrQuestion(object)} ` +
      `music_object=${pointerOrQuestion(musicObject)} ` +
      `${timelineDetail(timelineBefore)} ` +
      `stopwatch_compensated=${stopwatchCompensated} ` +
      `base_before=${resumeBaseBeforeAdjust === null ? "?" : resumeBaseBeforeAdjust} ` +
      `base_after=${resumeBaseAfterAdjust === null ? "?" : resumeBaseAfterAdjust} ` +
      `elapsed_before=${elapsedBefore === null ? "?" : elapsedBefore} ` +
      `elapsed_after=${elapsedAfter === null ? "?" : elapsedAfter} ` +
      `pause_first_elapsed=${
        pauseFirstElapsed === null ? "?" : pauseFirstElapsed
      } ` +
      `frame_anchor_elapsed=${
        pauseFrameAnchorElapsed === null ? "?" : pauseFrameAnchorElapsed
      } ` +
      `frame_anchor_age_ms=${
        frameAnchorAgeMs === null ? "?" : frameAnchorAgeMs
      } ` +
      `anchor_used=${pauseStartElapsed} ` +
      `anchor_source=${
        audioPhase.pauseAnchorSource === null
          ? "?"
          : audioPhase.pauseAnchorSource
      } ` +
      `anchor_wall_gap_ms=${pauseAnchorWallGapMs} ` +
      `delta_read_before=${elapsedDelta} ` +
      `elapsed_at_write=${
        elapsedAtWrite === null ? "?" : elapsedAtWrite
      } ` +
      `delta_applied=${deltaToWrite} ` +
      `delta_shadow_v16=${
        shadowOldDelta === null ? "?" : shadowOldDelta
      } ` +
      `anchor_error_after_ms=${
        anchorErrorAfter === null ? "?" : anchorErrorAfter
      } ` +
      `pause_phase_before_s=${
        audioPhase.pausePhaseBeforeS === null
          ? "?"
          : formatNumber(audioPhase.pausePhaseBeforeS)
      } ` +
      `audio_stop_delta_ms=${
        audioPhase.pauseAudioStopDeltaMs === null
          ? "?"
          : formatNumber(audioPhase.pauseAudioStopDeltaMs)
      } ` +
      `music_ms_frozen=[${msProbeDetail(msFrozenAtResume)}] ` +
      `music_ms_after_resume=[${msProbeDetail(msAfterResume)}] ` +
      `music_ms_resume_delta=${msResumeDelta === null ? "?" : msResumeDelta} ` +
      `music_ms_frozen_minus_anchor=${
        msFrozenAtResume.ms === null || audioPhase.pauseMsAtAnchor === null
          ? "?"
          : msFrozenAtResume.ms - audioPhase.pauseMsAtAnchor
      } ` +
      `audio_hold=[${audioSampleDetail(audioHold)}] ` +
      `audio_hold_vs_anchor_ms=${
        audioHold.audioMs === null || audioPhase.pauseAudioMsAtAnchor === null
          ? "?"
          : formatNumber(audioHold.audioMs - audioPhase.pauseAudioMsAtAnchor)
      } ` +
      `audio_resume=[${audioSampleDetail(audioAtResume)}] ` +
      `audio_resume_delta_ms=${
        audioResumeDeltaMs === null ? "?" : formatNumber(audioResumeDeltaMs)
      } ` +
      `elapsed_minus_audio_hold_ms=${
        elapsedMinusAudioHold === null
          ? "?"
          : formatNumber(elapsedMinusAudioHold)
      } ` +
      `obs_before=[${obsBefore}] ` +
      `obs_after=[${observationDetail(object)}] ` +
      `after=${timelineDetail(timelineAfter)} ` +
      `before=${musicStateDetail(musicResult.before)} ` +
      `after_music=${musicStateDetail(musicResult.after)} ` +
      `${countersDetail()} ${foregroundDetail()}`,
  );

  /*
   * Arm the audio-slaved resume gate while the anchor is still available.
   * It holds the scene clock until the raw counter has really moved again,
   * then re-anchors to the offset sampled before the pause.
   */
  /*
   * v37: the resume gate re-anchors the chart to the audio position, which
   * would silently cancel a seek by restoring the pre-seek chart time. A
   * resume that carries a seek therefore skips the gate; the chart clock is
   * the authority for that resume. v38 keeps the skip for the same reason:
   * the fresh voice's first sample is the seek target, and re-anchoring to
   * it would fight the single base write instead of helping it.
   */
  if (seekRequestedMs === 0) {
    armResumeSync(object, audioHold, now);
  } else {
    resumeSync = null;
    appendLog(
      "resume_sync_skipped",
      `reason=seek_applied chart_delta_ms=${seekChartMs} ` +
        `object=${pointerOrQuestion(object)}`,
    );
  }

  pauseStartElapsed = null;
  pauseFirstElapsed = null;
  pauseAnchorWallGapMs = 0;
  pauseFrameAnchorElapsed = null;
  pauseFrameAnchorAtMs = 0;
  pauseTimelineStart = null;
  return true;
}

/* ---------------------------------------------------------------- *
 * Run lifecycle
 *
 * A "run" is one attempt at one chart: the chart time at +0x13c on the same
 * scene object keeps advancing. Restart (the in-game "2" key) and song
 * changes both end the run without going through the scene finish path, so
 * they are recognised from a large backwards jump of +0x13c.
 *
 * Ending a run throws the pause away instead of compensating it: the clock
 * of a dying scene is not worth repairing, and the score of this run is
 * void anyway once training was used.
 * ---------------------------------------------------------------- */

function discardPauseOnThread(reason) {
  if (!pauseActive) {
    return false;
  }
  const object = pausedObject;
  const wallPauseMs = Date.now() - pausedAtMs;
  /* Clear the flag first so the observers below stay quiet. */
  pauseActive = false;
  resumeSync = null;
  lastAudioPositionCache = null;
  const before = readMusicState(musicObject);
  const musicResult = callMusicPause(0);
  counters.pauseDiscards += 1;
  appendLog(
    "pause_discarded",
    `reason=${reason} pause_ms=${wallPauseMs} ` +
      `object=${pointerOrQuestion(object)} ` +
      `music_object=${pointerOrQuestion(musicObject)} ` +
      `music_ok=${musicResult.ok} ` +
      `before=${musicStateDetail(before)} ` +
      `after=${musicStateDetail(musicResult.after)} ` +
      `${countersDetail()} ${foregroundDetail()}`,
  );
  pausedObject = null;
  lastAudioPositionCache = null;
  pausedSceneObject = null;
  pausedAtMs = 0;
  pauseRequested = false;
  resumeRequested = false;
  resumeRequestReason = "";
  pauseStartElapsed = null;
  pauseFirstElapsed = null;
  pauseAnchorWallGapMs = 0;
  pauseFrameAnchorElapsed = null;
  pauseFrameAnchorAtMs = 0;
  pauseTimelineStart = null;
  resumeTraceObject = null;
  resumeTraceRemaining = 0;
  resumeTraceAnchorElapsed = null;
  resumeTracePauseElapsedMs = null;
  /*
   * A queued seek dies with the pause: there is no resume write left to
   * fold it into, and carrying it into the next pause would move a chart
   * the user never asked to move.
   */
  if (pendingSeekMs !== 0 || pendingSeekPresses !== 0) {
    appendLog(
      "seek_discarded",
      `reason=${reason} chart_offset_ms=${pendingSeekMs} ` +
        `presses=${pendingSeekPresses} ` +
        `object=${pointerOrQuestion(object)} ${foregroundDetail()}`,
    );
  }
  pendingSeekMs = 0;
  pendingSeekPresses = 0;
  lastSeekTargetS = null;
  seekRunResyncPending = false;
  foreignAbortLogged = false;
  bodyGateLogged = false;
  pauseDriftLogged = false;
  pauseStalledLogged = false;
  return musicResult.ok;
}

function beginRunOnThread(object, fields, now) {
  const ended = lastRunEnd;
  /*
   * A settle call proves the previous run was a completed track.  A run
   * that produced no settle was torn down early - in practice the game's
   * "2" restart.  Combine that with the scene pointer and a short gap so a
   * quit-to-menu followed by a genuinely new pick is not mistaken for a
   * restart.
   */
  const previousCompleted =
    ended !== null && lastSettleAtMs >= ended.startMs && lastSettleAtMs <= now;
  const sameScene = ended !== null && samePointer(ended.object, object);
  const withinRestartWindow =
    ended !== null && now - ended.endMs <= RUN_RESTART_LINK_MS;
  /*
   * v43.2: a "2" press recorded during the previous attempt is evidence on
   * its own, because a restart may hand the chart a fresh scene object.
   */
  const keyEvidence =
    ended !== null &&
    restartKeySeenRun === ended.run &&
    restartKeySeenAtMs >= ended.startMs &&
    now - restartKeySeenAtMs <= RUN_RESTART_KEY_MS;
  const sceneEvidence = sameScene && withinRestartWindow;
  const restart =
    ended !== null && !previousCompleted && (sceneEvidence || keyEvidence);
  const restartSignal = !restart ? "-" : sceneEvidence ? "scene" : "key";
  const boundary = ended === null ? "first" : restart ? "restart" : "new_track";
  runActive = true;
  runObject = object;
  runT = fields.t13c;
  if (restart) {
    /*
     * Same track, new attempt: keep the logical track index and the void
     * latch, bring the panel back if it was open when the chart was
     * restarted, and re-apply the training rate the track had before the
     * restart.  Restarting is still the same track, so the training speed
     * belongs to it.
     */
    trackAttempt += 1;
    runTrainingUsed = false;
    trainingPanelVisible = ended.panelVisible;
    trainingPanelWriteState(true);
    if (pendingRestartRate !== null) {
      targetRate = pendingRestartRate;
      rateDirty = true;
      appendLog(
        "rate_restart_restored",
        `rate=${formatRate(targetRate)} run=${runIndex} attempt=${trackAttempt}`,
      );
    }
    pendingRestartRate = null;
  } else {
    runIndex += 1;
    /*
     * v43.3: advance the in-match track number.  A settled track tells us
     * exactly where we are; otherwise wrap 1 -> 2 -> 3 -> 1.
     */
    if (
      lastSettleTrack !== null &&
      lastSettleTrack >= 1 &&
      lastSettleTrack <= 3
    ) {
      trackIndex = (lastSettleTrack % 3) + 1;
    } else {
      trackIndex = trackIndex >= 1 && trackIndex < 3 ? trackIndex + 1 : 1;
    }
    trackAttempt = 1;
    runTrainingUsed = false;
    runTrainingArmed = false;
    if (pendingRestartRate !== null) {
      appendLog(
        "rate_restart_dropped",
        `previous=${formatRate(pendingRestartRate)} reason=new_track ` +
          `run=${runIndex}`,
      );
    }
    pendingRestartRate = null;
    /*
     * Safety net: a training rate must never leak into a fresh track even
     * if a run end was missed.  targetRate 1.0 means "no modulation"; the
     * game's own ViewTiming values are restored by restoreRateOnThread.
     */
    if (targetRate !== 1.0) {
      appendLog(
        "rate_target_cleared",
        `reason=new_track previous=${formatRate(targetRate)} run=${runIndex}`,
      );
    }
    targetRate = 1.0;
    rateDirty = false;
  }
  counters.runStarts += 1;
  /* A new run starts a new phase baseline; counter origins are per-run. */
  resetAudioPhase();
  /* v24 rate deltas are per-run too; a stale sample would fake a huge rate. */
  resetAudioRate();
  /*
   * A run may start long after the user picked a rate; force the first gated
   * frame of this run to write it instead of waiting for the throttle.
   */
  if (targetRate !== 1.0) {
    rateDirty = true;
  }
  lastRateApplyAttemptMs = 0;
  lastRunStartMs = now;
  appendLog(
    "run_started",
    `run=${runIndex} track=${trackIndex} attempt=${trackAttempt} ` +
      `boundary=${boundary} ` +
      `restart_signal=${restartSignal} scene_match=${sameScene ? 1 : 0} ` +
      `prev_scene=${pointerOrQuestion(ended === null ? null : ended.object)} ` +
      `prev_end=${ended === null ? "-" : ended.reason} ` +
      `prev_completed=${previousCompleted ? 1 : 0} settle_count=${settleCount} ` +
      `restart_key=${restartKeySeenRun === runIndex ? 1 : 0} ` +
      `object=${pointerOrQuestion(object)} ${timelineDetail(fields)} ` +
      `${stopwatchDetail(readStopwatch(object))} ` +
      `music_object=${pointerOrQuestion(musicObject)} ` +
      `${rateCompact()} ${noteSpeedDetail(object)} ${soundProbeDetail()} ` +
      `${countersDetail()} ${foregroundDetail()}`,
  );
  void now;
}

function endRunOnThread(reason) {
  if (!runActive) {
    return;
  }
  const endMs = Date.now();
  const endedObject = runObject;
  const endedStartMs = lastRunStartMs;
  const panelVisible = trainingPanelVisible;
  const wasPaused = pauseActive;
  const used = runTrainingUsed;
  const armed = runTrainingArmed;
  const rateAtEnd = targetRate;
  if (wasPaused) {
    discardPauseOnThread(`run_end_${reason}`);
  }
  restoreRateOnThread(`run_end_${reason}`);
  /*
   * v43.1: remember the track's rate.  The game is always handed back at
   * 1.00x, and beginRunOnThread re-applies this value only if the next run
   * is the same track restarted.
   */
  pendingRestartRate = rateAtEnd !== 1.0 ? rateAtEnd : null;
  counters.runEnds += 1;
  appendLog(
    "run_ended",
    `reason=${reason} run=${runIndex} track=${trackIndex} ` +
      `attempt=${trackAttempt} ` +
      `scene=${pointerOrQuestion(lastSceneObject)} ` +
      `run_scene=${pointerOrQuestion(endedObject)} ` +
      `chart_t=${formatNumber(runT)} ` +
      `was_paused=${wasPaused} training_used=${used} ` +
      `score_voided=${armed} ` +
      `rate_at_end=${formatRate(rateAtEnd)} ` +
      `restart_rate_pending=${pendingRestartRate === null ? 0 : 1} ` +
      `settle_at_end=${lastSettleAtMs >= endedStartMs ? 1 : 0} ` +
      `restart_key=${restartKeySeenRun === runIndex ? 1 : 0} ` +
      `${rateCompact()} ${soundProbeDetail()} ` +
      `${countersDetail()} ${foregroundDetail()}`,
  );
  /*
   * Remember how this attempt ended.  beginRunOnThread uses the settle
   * counter to decide whether the next run is this same track restarted
   * (no settle) or a genuinely new track (settle happened).
   */
  lastRunEnd = {
    object: endedObject,
    startMs: endedStartMs,
    endMs,
    reason,
    run: runIndex,
    attempt: trackAttempt,
    panelVisible,
  };
  runActive = false;
  runObject = null;
  runT = 0;
  runTrainingUsed = false;
  /*
   * The per-track void latch deliberately survives endRunOnThread: the chart
   * scene can go idle (RUN_IDLE_MS) before the separate settle function runs,
   * and the settle hook is the only consumer.  It is cleared by the next
   * beginRunOnThread and by the settle hook itself.
   */
  trainingPanelVisible = false;
  runState.object = null;
  runState.lastT = 0;
  runState.advancingTicks = 0;
  runState.sinceMs = 0;
  lastF8ActionMs = Date.now();
  resumeSync = null;
  lastAudioPositionCache = null;
  /* Never let a seek survive the run it was queued in. */
  pendingSeekMs = 0;
  pendingSeekPresses = 0;
  lastSeekTargetS = null;
  seekRunResyncPending = false;
  /*
   * Drop the audio observation state without touching the game: the scene
   * may already be gone, so no playback-position call is made here.
   */
  resetAudioPhase();
}

/*
 * Called once per scene-gate tick.
 *
 * Only the gameplay scene reaches this thunk: menu and attract scenes drive
 * their own clocks through FUN_00dd7720 and never tick here. Inside a chart
 * the only field that actually advances is the chart time at +0x13c
 * (~60 units per second); it is the sole run-identity field.
 *
 * Arming therefore needs the same object to keep advancing for RUN_ARM_MS. A
 * large backwards jump in chart time means the chart was restarted.
 */
function observeRunBoundary(object, t, now) {
  if (t === null) {
    return;
  }
  let sameObject = samePointer(runState.object, object);
  const prevT = sameObject ? runState.lastT : 0;
  const advanced = sameObject && t !== prevT;
  const dropped = sameObject && prevT - t > RUN_RESTART_DROP_FRAMES;

  if (runActive && sameObject && seekRunResyncPending) {
    /*
     * v37: this tick is the first one after a seek moved the chart clock,
     * so the delta is the seek itself, not a restart. Adopt the new
     * position and keep the run (and its score-voiding flag) alive.
     */
    seekRunResyncPending = false;
    runState.lastT = t;
    runT = t;
    appendLog(
      "run_resynced",
      `reason=seek t=${formatNumber(t)} prev_t=${formatNumber(prevT)} ` +
        `object=${pointerOrQuestion(object)} ` +
        `seek_target_s=${
          lastSeekTargetS === null ? "?" : formatNumber(lastSeekTargetS)
        }`,
    );
    return;
  }

  if (runActive) {
    if (!sameObject) {
      endRunOnThread("scene_changed");
      sameObject = false;
    } else if (dropped) {
      endRunOnThread("chart_restart");
      sameObject = false;
    } else {
      runState.lastT = t;
      runT = t;
      return;
    }
  }

  if (!sameObject) {
    runState.object = object;
    runState.lastT = t;
    runState.advancingTicks = 0;
    runState.sinceMs = now;
    return;
  }
  if (advanced) {
    runState.advancingTicks += 1;
  }
  runState.lastT = t;
  if (runState.advancingTicks >= 2 && now - runState.sinceMs >= RUN_ARM_MS) {
    beginRunOnThread(object, readTimelineFields(object), now);
  }
}

/*
 * Called from an observer when a path other than the gated +0xbc callback
 * advances the scene while we are paused. Every such path (restart, song
 * change, scene teardown) means the paused run is over, so the pause is
 * dropped and the run boundary is closed. Logged once per pause.
 */
function abortPauseFromForeign(source) {
  if (!pauseActive || resumeInProgress) {
    return;
  }
  counters.foreignAborts += 1;
  if (!foreignAbortLogged) {
    foreignAbortLogged = true;
    appendLog(
      "foreign_progress_during_pause",
      `source=${source} object=${pointerOrQuestion(pausedSceneObject)} ` +
        `body_self=${pointerOrQuestion(lastBodySelf)} ` +
        `body_return=${pointerOrQuestion(lastBodyReturn)} ` +
        `body_return_rva=0x${(lastBodyReturn === null ? 0 : (addonRva(lastBodyReturn) ?? 0)).toString(16)} ` +
        `${timelineDetail(readTimelineFields(pausedSceneObject))} ` +
        `${countersDetail()} ${foregroundDetail()}`,
    );
  }
  endRunOnThread(`foreign_${source}`);
}

/* ---------------------------------------------------------------- *
 * Pause drift watch
 *
 * The gate should make every frame advance observable in the counters,
 * but a silent advance (a path that touches the object without going
 * through any observed function) would still move the chart. Compare the
 * chart time at +0x13c against the pause snapshot and report it.
 * ---------------------------------------------------------------- */

function checkPauseDrift(object) {
  if (pauseTimelineStart === null || pauseDriftLogged) {
    return;
  }
  const current = readTimelineFields(object);
  if (current === null) {
    return;
  }
  const chartDrift = current.t13c - pauseTimelineStart.t13c;
  if (chartDrift > PAUSE_DRIFT_CHART_S) {
    pauseDriftLogged = true;
    counters.pauseDrifts += 1;
    appendLog(
      "pause_drift",
      `object=${pointerOrQuestion(object)} ` +
        `chart_drift_s=${formatNumber(chartDrift)} ` +
        `from=${timelineDetail(pauseTimelineStart)} ` +
        `now=${timelineDetail(current)} ${countersDetail()}`,
    );
  }
}

/* ---------------------------------------------------------------- *
 * Scene gate: thunk 0x00443135 -> FUN_00dd42d0
 * ---------------------------------------------------------------- */

function forwardSceneUpdate(object) {
  try {
    originalSceneUpdate(object);
  } catch (error) {
    counters.sceneForwardFailures += 1;
    appendLog(
      "scene_forward_error",
      `object=${pointerOrQuestion(object)} error=${String(error)}`,
    );
  }
}

/*
 * Per-frame samples after every resume: the timeline fields, scene+0x300
 * and the ADX2 playback counter are plain reads, so the trace costs well
 * under a millisecond per frame (v17 hardware logs show the Stopwatch reader
 * itself reporting read=0ms). The final sample also reads the Stopwatch once
 * so the settled elapsed value can be compared with the pause anchor, and it
 * closes the pause with a phase summary.
 */
function traceResumeFrame(object, now) {
  if (resumeTraceRemaining <= 0) {
    return;
  }
  if (!samePointer(resumeTraceObject, object)) {
    resumeTraceRemaining = 0;
    resumeTraceObject = null;
    return;
  }
  resumeTraceRemaining -= 1;
  const index = RESUME_TRACE_FRAMES - resumeTraceRemaining;
  const fields = readTimelineFields(object);
  const stopwatch = readStopwatch(object);
  const sceneClock = readSceneClock();
  const audio = takeAudioSample(object);
  const previous = audioPhase.tracePrev;
  const dSceneMs =
    previous === null ||
    previous.sceneClock === null ||
    audio.sceneClock === null
      ? null
      : (audio.sceneClock - previous.sceneClock) * 1000;
  const dAudioMs =
    previous === null ||
    previous.audioMs === null ||
    audio.audioMs === null
      ? null
      : audio.audioMs - previous.audioMs;
  const dPhaseMs =
    dSceneMs === null || dAudioMs === null ? null : dSceneMs - dAudioMs;
  audioPhase.tracePrev = {
    sceneClock: audio.sceneClock,
    audioMs: audio.audioMs,
  };
  let elapsedText = "skipped";
  if (resumeTraceRemaining === 0) {
    const elapsed = elapsedNow(object);
    elapsedText = elapsed === null ? "?" : String(elapsed);
  }
  appendLog(
    "resume_frame",
    `index=${index}/${RESUME_TRACE_FRAMES} ` +
      `object=${pointerOrQuestion(object)} ` +
      `${timelineDetail(fields)} ` +
      `scene_clock_300=${
        sceneClock === null ? "?" : formatNumber(sceneClock)
      } ` +
      `chart_seconds=${
        sceneClock === null ? "?" : formatNumber(sceneClock / 60)
      } ` +
      (index <= 2 && lastSeekTargetS !== null
        ? `seek_target_s=${formatNumber(lastSeekTargetS)} `
        : "") +
      `[${audioSampleDetail(audio)}] ` +
      `d_scene_ms=${dSceneMs === null ? "?" : formatNumber(dSceneMs)} ` +
      `d_audio_ms=${dAudioMs === null ? "?" : formatNumber(dAudioMs)} ` +
      `d_phase_ms=${dPhaseMs === null ? "?" : formatNumber(dPhaseMs)} ` +
      `stopwatch_base=${stopwatch === null ? "?" : stopwatch.base} ` +
      `stopwatch_accumulated=${
        stopwatch === null ? "?" : stopwatch.accumulated
      } ` +
      `stopwatch_stopped=${stopwatch === null ? "?" : stopwatch.stopped} ` +
      `anchor_used=${
        resumeTraceAnchorElapsed === null ? "?" : resumeTraceAnchorElapsed
      } ` +
      `pause_elapsed_ms=${
        resumeTracePauseElapsedMs === null ? "?" : resumeTracePauseElapsedMs
      } ` +
      `elapsed_at_frame_end=${elapsedText} ` +
      `${index === 1 ? `tick_stall_ms=${Date.now() - now} ` : ""}` +
      `wall_ms=${now}`,
  );
  if (resumeTraceRemaining === 0) {
    logPausePhaseSummary(audio);
    resumeTraceObject = null;
    resumeTraceAnchorElapsed = null;
    resumeTracePauseElapsedMs = null;
    /* The seek target is only meaningful for the resume that applied it. */
    lastSeekTargetS = null;
  }
}

/*
 * Close one pause in the log.
 *
 * The number that matters is how much the chart/audio phase changed across
 * the whole pause, so phase_gain_ms compares the phase at the end of this
 * trace with the phase at the end of the previous one (or, for the first
 * pause, with the phase sampled at the pause call). Comparing against the
 * anchor sample instead would always report the 14 ms the chart is supposed
 * to catch up on resume and make a correct compensation look wrong.
 */
function logPausePhaseSummary(audio) {
  const callS = audioPhase.pausePhaseAtCallS;
  const beforeS = audioPhase.pausePhaseBeforeS;
  const afterS = audioPhase.pausePhaseAfterResumeS;
  const endS = audio.phaseS;
  const baselineS =
    audioPhase.traceBaselineS === null ? callS : audioPhase.traceBaselineS;
  const gainS =
    baselineS === null || endS === null ? null : endS - baselineS;
  const gainMs = gainS === null ? null : gainS * 1000;
  if (gainS !== null) {
    audioPhase.cumulativeGainS += gainS;
  }
  if (endS !== null) {
    audioPhase.traceBaselineS = endS;
  }
  appendLog(
    "pause_phase_summary",
    `pause_index=${audioPhase.pauseIndex} ` +
      `phase_at_call_s=${callS === null ? "?" : formatNumber(callS)} ` +
      `phase_before_s=${beforeS === null ? "?" : formatNumber(beforeS)} ` +
      `phase_after_resume_s=${
        afterS === null ? "?" : formatNumber(afterS)
      } ` +
      `phase_gain_ms=${gainMs === null ? "?" : formatNumber(gainMs)} ` +
      `phase_at_trace_end_s=${
        endS === null ? "?" : formatNumber(endS)
      } ` +
      `cumulative_gain_ms=${formatNumber(
        audioPhase.cumulativeGainS * 1000,
      )} ` +
      `verdict=${phaseVerdict(gainS)} ` +
      `anchor_source=${
        audioPhase.pauseAnchorSource === null
          ? "?"
          : audioPhase.pauseAnchorSource
      } ` +
      `anchor_measured_delta_ms=${
        audioPhase.pauseAnchorMeasuredDeltaMs === null
          ? "?"
          : formatNumber(audioPhase.pauseAnchorMeasuredDeltaMs)
      } ` +
      `audio_stop_delta_ms=${
        audioPhase.pauseAudioStopDeltaMs === null
          ? "?"
          : formatNumber(audioPhase.pauseAudioStopDeltaMs)
      } ` +
      `audio_hold_vs_anchor_ms=${
        audioPhase.pauseAudioHoldVsAnchorMs === null
          ? "?"
          : formatNumber(audioPhase.pauseAudioHoldVsAnchorMs)
      } ` +
      `audio_resume_delta_ms=${
        audioPhase.pauseAudioResumeDeltaMs === null
          ? "?"
          : formatNumber(audioPhase.pauseAudioResumeDeltaMs)
      } ` +
      `anchor_minus_audio_ms=${
        audioPhase.pauseElapsedMinusAudioMs === null
          ? "?"
          : formatNumber(audioPhase.pauseElapsedMinusAudioMs)
      } ` +
      `anchor_error_after_ms=${
        audioPhase.pauseAnchorErrorAfterMs === null
          ? "?"
          : formatNumber(audioPhase.pauseAnchorErrorAfterMs)
      } ` +
      `sync_hold_frames=${
        audioPhase.pauseSyncHoldFrames === null
          ? "?"
          : audioPhase.pauseSyncHoldFrames
      } ` +
      `sync_correction_ms=${
        audioPhase.pauseSyncCorrectionMs === null
          ? "?"
          : formatNumber(audioPhase.pauseSyncCorrectionMs)
      } ` +
      `elapsed_minus_audio_hold_ms=${
        audioPhase.pauseElapsedMinusAudioHoldMs === null
          ? "?"
          : formatNumber(audioPhase.pauseElapsedMinusAudioHoldMs)
      } ` +
      `audio_units=${
        audioPhase.unitsPerSecond === null
          ? "?"
          : formatNumber(audioPhase.unitsPerSecond)
      } ` +
      `audio_units_measured=${
        audioPhase.unitsMeasured === null
          ? "?"
          : formatNumber(audioPhase.unitsMeasured)
      } `,
  );
}

function sceneGateTick(object) {
  const now = Date.now();
  counters.sceneCalls += 1;
  lastSceneObject = object;
  lastSceneAtMs = now;
  const sceneT = updateSceneLiveness(object, now);

  if (!sessionActive) {
    counters.sceneForwarded += 1;
    forwardSceneUpdate(object);
    return;
  }

  observeRunBoundary(object, sceneT, now);

  if (resumeRequested && !resumeInProgress) {
    const reason = resumeRequestReason || "f8_hotkey";
    resumeRequested = false;
    resumeRequestReason = "";
    if (pauseActive) {
      endPauseOnThread(now, reason);
    }
  }

  /*
   * Audio-slaved resume gate. While the music has not restarted yet, hold
   * the scene clock at the pause anchor instead of letting the chart run
   * ahead of silence. Placed before the pause request so a second F8 during
   * the hold releases the gate and then pauses normally.
   */
  if (resumeSync !== null && !pauseActive && resumeSyncTick(object, now)) {
    return;
  }

  if (pauseRequested && !pauseActive) {
    pauseRequested = false;
    if (now - pauseRequestedAtMs > PAUSE_REQUEST_TTL_MS) {
      appendLog(
        "f8_request_expired",
        `age_ms=${now - pauseRequestedAtMs} ` +
          `object=${pointerOrQuestion(object)} ${gateDetail(now)} ` +
          `${countersDetail()}`,
      );
    } else {
      beginPauseOnThread(object, now);
    }
  }

  if (pendingSessionStop && !pauseActive) {
    finalizeStopSession(pendingStopReason || "pending");
  }

  /*
   * Apply a pending rate change on the game thread, right before this frame
   * is forwarded. Gated on runActive so menus and the result screen keep
   * their normal speed.
   */
  if (
    runActive &&
    !pauseActive &&
    rateDirty &&
    now - lastRateApplyAttemptMs >= 100
  ) {
    lastRateApplyAttemptMs = now;
    applyRateOnThread("rate_dirty", object);
  }

  if (pauseActive) {
    if (!samePointer(object, pausedSceneObject)) {
      counters.pauseObjectSwitches += 1;
      appendLog(
        "pause_object_switch",
        `paused=${pointerOrQuestion(pausedSceneObject)} ` +
          `current=${pointerOrQuestion(object)} ${countersDetail()}`,
      );
      endPauseOnThread(now, "scene_object_switch");
    } else {
      counters.sceneSkipped += 1;
      /* Pause path only: read the full timeline once for the two log lines. */
      const fields = readTimelineFields(object);
      /*
       * Independent anchor candidate: the first frame the gate actually
       * swallowed. One read only, so the trace stays cheap.
       */
      if (pauseFrameAnchorElapsed === null) {
        const frameAnchor = elapsedNow(object);
        pauseFrameAnchorElapsed = frameAnchor;
        pauseFrameAnchorAtMs = now;
        audioPhase.lastPauseSampleAtMs = now;
        const frameAudio = takeAudioSample(object);
        const frameMs = readMsProbe("first_paused_frame");
        audioPhase.pauseMsFirstPausedFrame = frameMs.ms;
        appendLog(
          "f8_pause_frame_anchor",
          `object=${pointerOrQuestion(object)} ` +
            `frame_anchor_elapsed=${
              frameAnchor === null ? "?" : frameAnchor
            } ` +
            `anchor_used=${pauseStartElapsed} ` +
            `anchor_first=${
              pauseFirstElapsed === null ? "?" : pauseFirstElapsed
            } ` +
            `age_ms=${pausedAtMs === 0 ? "?" : now - pausedAtMs} ` +
            `frame_audio=[${audioSampleDetail(frameAudio)}] ` +
            `frame_audio_minus_anchor_ms=${
              frameAudio.audioMs === null ||
              audioPhase.pauseAudioMsAtAnchor === null
                ? "?"
                : formatNumber(
                    frameAudio.audioMs - audioPhase.pauseAudioMsAtAnchor,
                  )
            } ` +
            `music_ms_frozen=[${msProbeDetail(frameMs)}] ` +
            `music_ms_frozen_minus_anchor=${
              frameMs.ms === null || audioPhase.pauseMsAtAnchor === null
                ? "?"
                : frameMs.ms - audioPhase.pauseMsAtAnchor
            } ` +
            `${timelineDetail(fields)} ` +
            `${stopwatchDetail(readStopwatch(object))} ` +
            `${countersDetail()}`,
        );
      }
      checkPauseDrift(object);
      /*
       * Keep sampling the audio counter while paused. It must not move; any
       * movement here means the stream is still running or the handle points
       * at a different playback.
       */
      if (now - audioPhase.lastPauseSampleAtMs >= AUDIO_PAUSE_SAMPLE_MS) {
        audioPhase.lastPauseSampleAtMs = now;
        const pausedAudio = takeAudioSample(object);
        const pausedMs = readMsProbe("pause_sample");
        const pausedElapsed = elapsedNow(object);
        appendLog(
          "pause_audio_sample",
          `pause_index=${audioPhase.pauseIndex} ` +
            `pause_age_ms=${pausedAtMs === 0 ? "?" : now - pausedAtMs} ` +
            `pause_elapsed=${pausedElapsed === null ? "?" : pausedElapsed} ` +
            `[${audioSampleDetail(pausedAudio)}] ` +
            `[${msProbeDetail(pausedMs)}] ` +
            `audio_vs_anchor_ms=${
              pausedAudio.audioMs === null ||
              audioPhase.pauseAudioMsAtAnchor === null
                ? "?"
                : formatNumber(
                    pausedAudio.audioMs - audioPhase.pauseAudioMsAtAnchor,
                  )
            } ` +
            `music_ms_pause_vs_anchor=${
              pausedMs.ms === null || audioPhase.pauseMsAtAnchor === null
                ? "?"
                : pausedMs.ms - audioPhase.pauseMsAtAnchor
            } ` +
            `${timelineDetail(fields)} ${countersDetail()}`,
        );
      }
      return;
    }
  }

  /*
   * v24 snapshot of every playing node in the sound map. v32 slowed it to
   * 15 s; v33 turns it off because every sample in v32 still failed with
   * no_playing_node while its synchronous tree walk cost a 42-61 ms frame
   * gap at each tick. The function is kept for manual re-enable. Log-only,
   * never during pause.
   */
  if (
    AUDIO_RATE_SAMPLE_MS > 0 &&
    runActive &&
    !pauseActive &&
    now - audioRate.lastSampleAtMs >= AUDIO_RATE_SAMPLE_MS
  ) {
    sampleAudioRate(now);
  }

  counters.sceneForwarded += 1;
  /*
   * The resume handler and its log lines can take tens of milliseconds, so
   * the sample taken inside endPauseBody would make frame 1 look like a huge
   * joint jump. Re-base the trace right before the forward: frame 1 then
   * shows exactly one scene update, the same way later frames do.
   */
  if (resumeTraceRemaining > 0 && samePointer(resumeTraceObject, object)) {
    const baseline = takeAudioSample(object);
    audioPhase.tracePrev = {
      sceneClock: baseline.sceneClock,
      audioMs: baseline.audioMs,
    };
  }
  forwardSceneUpdate(object);
  traceResumeFrame(object, now);
}

function installSceneGate() {
  if (replacementsInstalled) {
    return;
  }
  sceneGate = new NativeCallback(
    function (self) {
      sceneGateTick(ptr(self));
    },
    "void",
    ["pointer"],
    "thiscall",
  );
  Interceptor.replace(addresses.sceneThunk, sceneGate);
  replacementsInstalled = true;
}

/* ---------------------------------------------------------------- *
 * Observers
 * ---------------------------------------------------------------- */

/*
 * Interceptor.attach() has no this.return(); the old call threw
 * "TypeError: not a function" on every paused frame and the body still ran.
 * The supported way to skip a hooked body on ia32 is to write the caller's
 * return address into EIP. The hook fires before the callee prologue runs, so
 * ESP still points at the return-address slot and the jump is exactly a plain
 * RET.
 *
 * FUN_00dd42d0 is safe to skip that way. Its direct caller is the dispatcher
 * at 0x00dd6920 (return address 0x00dd693a):
 *
 *   0x9d6920  mov  eax,[esp+4]        ; entry index
 *   0x9d6926  cmp  eax,0x14 / ja 0x9d693a
 *   0x9d692b  mov  ecx,[edx+0x100]
 *   0x9d6934  mov  eax,[edx+eax*4+8]  ; command table slot
 *   0x9d6938  call eax
 *   0x9d693a  ret  4                  ; never reads EAX
 *
 * The callee itself ends with a bare RET (it has been called through a
 * fastcall NativeFunction for thousands of frames without stack drift), so
 * neither the return value nor the stack is left dangling by the skip.
 */
function skipSceneUpdateBody(invocation) {
  try {
    const context = invocation.context;
    const target = invocation.returnAddress.toUInt32();
    try {
      /* ia32 CpuContext exposes EIP as a plain 32-bit number. */
      context.eip = target;
    } catch (numberError) {
      /* Newer Frida builds accept a NativePointer for the same field. */
      context.eip = invocation.returnAddress;
    }
    counters.sceneBodySkipped += 1;
    if (!bodySkipConfirmed) {
      bodySkipConfirmed = true;
      const after = context.eip;
      const afterValue =
        typeof after === "number" ? after >>> 0 : after.toUInt32();
      appendLog(
        "scene_body_skip_armed",
        `target=0x${target.toString(16)} eip_after=0x${afterValue.toString(16)} ` +
          `caller_rva=0x${(addonRva(invocation.returnAddress) ?? 0).toString(16)}`,
      );
    }
    return true;
  } catch (error) {
    counters.sceneBodySkipFailures += 1;
    if (counters.sceneBodySkipFailures <= 2) {
      appendLog("scene_body_skip_failed", `error=${String(error)}`);
    }
    return false;
  }
}

/* ---------------------------------------------------------------- *
 * v24 rate parameter reads (no hooks)
 *
 * FUN_01331730(playback, float)    cdecl, args at [esp+4]/[esp+8]
 *   -> FUN_0137838e(playback+0xb4, 0, valueBits)
 *   -> FUN_013783cc(table, 0, valueBits)    cdecl, three stack args
 *   -> FUN_01331f0e(playback)               commit pass over voices
 *
 * v23 observed that chain with four Interceptor hooks and measured how
 * often the game walks it: FUN_01331730 alone ran ~16078 times in a
 * 3-minute session, and that is what collapsed the frame rate to 5-8 fps.
 * v24 never installs those hooks. id 0 of the music parameter table is
 * read directly at key-press time (musicRateParamInfo) and the snapshot
 * is only taken by the 2.5 s audio sample.
 * ---------------------------------------------------------------- */


function paramTableLookup(table, id) {
  if (table === null || table === 0 || !pointerMapped(ptr(table))) {
    return null;
  }
  const count = readU32Safe(ptr(table).add(RATE_PARAM_COUNT));
  if (count === null) {
    return null;
  }
  const limit = Math.min(count, 0x40);
  for (let index = 0; index < limit; index += 1) {
    const entry = ptr(table).add(index * 8);
    if (readU16Safe(entry) === id) {
      return {
        count,
        index,
        value: readFloatSafe(entry.add(4)),
      };
    }
  }
  return { count, index: -1, value: null };
}

function rateChainDetail() {
  return `rate_chain_hooks=off ${musicParamDetail("music")}`;
}

function installRateCommandObservers() {
  /*
   * v24: intentionally empty. No Interceptor is attached to FUN_01331730,
   * FUN_013783cc, FUN_01331f0e or FUN_0132c894.
   */
}

function installObservers() {
  /*
   * v32: MUSIC_POSITION_CALLER_RVA is compared against this pointer once
   * per frame. Building a synthetic RVA (pointer subtraction + allocation +
   * try/catch) on every call was pure hot-path overhead.
   */
  musicPositionCallerAddress = gameModule.base.add(MUSIC_POSITION_CALLER_RVA);
  installRateCommandObservers();
  Interceptor.attach(addresses.sceneUpdate, {
    onEnter() {
      counters.sceneBodyCalls += 1;
      /*
       * thiscall on x86: ECX is the scene object. Record it with the caller
       * so a body call that bypasses the replaced +0xbc thunk can be told
       * apart from an update of a different scene object.
       */
      const bodySelf = this.context.ecx;
      lastBodySelf = bodySelf;
      lastBodyReturn = this.returnAddress;
      if (pauseActive && !resumeInProgress) {
        counters.sceneBodyCallsDuringPause += 1;
        if (samePointer(ptr(bodySelf), pausedSceneObject)) {
          counters.bodySameObjectDuringPause += 1;
          /*
           * The 21-entry command dispatcher at 0x00dd6920 calls this body
           * directly, bypassing the replaced +0xbc thunk. Skip the body for
           * the paused scene so no chart scheduling happens at all while the
           * pause is held.
           */
          if (!bodyGateLogged) {
            bodyGateLogged = true;
            appendLog(
              "scene_body_gated",
              `paused=${pointerOrQuestion(pausedSceneObject)} ` +
                `body_self=${hex(bodySelf)} ` +
                `body_return=${hex(this.returnAddress)} ` +
                `body_return_rva=0x${(addonRva(this.returnAddress) ?? 0).toString(16)} ` +
                `${countersDetail()} ${foregroundDetail()}`,
            );
          }
          skipSceneUpdateBody(this);
        } else {
          counters.bodyOtherObjectDuringPause += 1;
          if (counters.bodyOtherObjectDuringPause <= 3) {
            appendLog(
              "scene_body_other_object",
              `paused=${pointerOrQuestion(pausedSceneObject)} ` +
                `body_self=${hex(bodySelf)} ` +
                `body_return=${hex(this.returnAddress)} ` +
                `body_return_rva=0x${(addonRva(this.returnAddress) ?? 0).toString(16)} ` +
                `${countersDetail()} ${foregroundDetail()}`,
            );
          }
        }
      }
    },
  });

  Interceptor.attach(addresses.sceneFinish, {
    onEnter() {
      counters.finishCalls += 1;
      if (pauseActive && !resumeInProgress) {
        counters.finishCallsDuringPause += 1;
        abortPauseFromForeign("scene_finish");
      }
    },
  });

  Interceptor.attach(addresses.scenePartyWait, {
    onEnter() {
      counters.partyWaitCalls += 1;
      if (pauseActive && !resumeInProgress) {
        counters.partyWaitCallsDuringPause += 1;
        abortPauseFromForeign("scene_party_wait");
      }
    },
  });

  Interceptor.attach(addresses.frameUpdate, {
    onEnter() {
      counters.frameCalls += 1;
      if (pauseActive && !resumeInProgress) {
        counters.frameCallsDuringPause += 1;
        abortPauseFromForeign("frame_update");
      }
    },
  });

  Interceptor.attach(addresses.fixedStep, {
    onEnter() {
      counters.fixedStepCalls += 1;
      if (pauseActive && !resumeInProgress) {
        counters.fixedStepCallsDuringPause += 1;
        abortPauseFromForeign("fixed_step");
      }
    },
  });

  Interceptor.attach(addresses.contentClock, {
    onEnter() {
      counters.contentClockCalls += 1;
      if (pauseActive && !resumeInProgress) {
        counters.contentClockCallsDuringPause += 1;
        abortPauseFromForeign("content_clock");
      }
      /* Only the pause path reads the clock object; skip the allocation. */
      if (pauseActive || pauseRequested || resumeInProgress) {
        this.clockObject = ptr(this.context.ecx);
      }
    },
    onLeave() {
      /*
       * v32: this hook is hot (every frame). Only a timestamp is taken during
       * normal play; the scene-clock and t13c reads, and the per-frame
       * sampleClockRate history, now run only around a pause request/resume,
       * where their result is actually logged. The v31 build allocated a
       * clockTrace.prev object and a timeline record on every frame here.
       */
      const now = Date.now();
      /*
       * v32 frame-gap watchdog. The content-clock update runs exactly once
       * per frame (v31 counters: content_clock == frame_calls), so the wall
       * time between two onLeave calls is the frame time the player feels.
       * Gaps are only counted during an unpaused run and below
       * FRAME_GAP_HUGE_MS, so loading screens and pause transitions are not
       * reported as stutter. Each logged gap carries the age of the last log
       * flush, the last fsync, the last periodic audio sample and the last
       * heartbeat: if every spike shows a fresh flush, logging is the cause;
       * if none does, the probe's periodic work is not the cause.
       */
      const gapMs =
        lastClockLeaveWallMs === 0 ? 0 : now - lastClockLeaveWallMs;
      lastClockLeaveWallMs = now;
      if (
        gapMs >= FRAME_GAP_LOG_MS &&
        gapMs < FRAME_GAP_HUGE_MS &&
        runActive &&
        !pauseActive &&
        !pauseRequested &&
        !resumeInProgress
      ) {
        counters.frameGaps40 += 1;
        if (gapMs >= 80) {
          counters.frameGaps80 += 1;
        }
        if (gapMs > counters.frameGapMaxMs) {
          counters.frameGapMaxMs = gapMs;
        }
        if (counters.frameGapLogged < FRAME_GAP_LOG_LIMIT) {
          counters.frameGapLogged += 1;
          appendLog(
            "frame_gap",
            `gap_ms=${gapMs} since_write_ms=${
              lastLogFlushWallMs === 0 ? "?" : now - lastLogFlushWallMs
            } since_sync_ms=${
              lastLogSyncWallMs === 0 ? "?" : now - lastLogSyncWallMs
            } since_audio_rate_ms=${
              audioRate.lastSampleAtMs === 0
                ? "?"
                : now - audioRate.lastSampleAtMs
            } since_heartbeat_ms=${
              lastHeartbeatWallMs === 0 ? "?" : now - lastHeartbeatWallMs
            } log_pending=${logPendingLines} ` +
              `frame_calls=${counters.frameCalls} ` +
              `run_t=${formatNumber(runT)} ` +
              `gap_total_40=${counters.frameGaps40} ` +
              `gap_total_80=${counters.frameGaps80} ` +
              `gap_max_ms=${counters.frameGapMaxMs}`,
          );
        }
      } else if (gapMs >= FRAME_GAP_HUGE_MS && runActive && !pauseActive) {
        counters.frameGapsHuge += 1;
      }
      if (!pauseActive && !pauseRequested && !resumeInProgress) {
        return;
      }
      lastClockLeaveScene = readSceneClock();
      const leaveFields = readTimelineFields(this.clockObject);
      lastClockLeaveT13c = leaveFields === null ? null : leaveFields.t13c;
    },
  });

  /*
   * Intercept FUN_0132EFA6 for music-object discovery only.
   * The caller FUN_01261616 pushes the music-object address; we use
   * this to learn (and keep current) the music-object pointer.
   *
   * Object discovery is suppressed during pause so the pointer does
   * not drift across pause/resume cycles.
   *
   * The actual audio counter is captured by a separate observer on
   * FUN_01332214 (see installRawCounterObserver below).
   */
  Interceptor.attach(addresses.playbackPosition, {
    onEnter() {
      counters.positionReads += 1;
      if (!sessionActive || pauseActive) {
        return;
      }
      /*
       * v32: cheap exit before touching the stack. The music object changes
       * between songs only, so a 250 ms refresh is plenty and keeps the
       * per-frame cost here to a counter and a Date.now().
       */
      if (
        musicObject !== null &&
        Date.now() - musicObjectLearnedAtMs < MUSIC_LEARN_MIN_INTERVAL_MS
      ) {
        return;
      }
      if (!this.returnAddress.equals(musicPositionCallerAddress)) {
        return;
      }
      counters.callerMatches += 1;
      const object = ptr(ptr(this.context.esp).add(4).readPointer());
      learnMusicCandidate(object);
    },
  });

  /*
   * Intercept FUN_01332214, the innermost counter-getter that
   * FUN_0132cf00 calls after acquiring its lock.  This function
   * returns the raw 64-bit playback counter in EDX:EAX.
   *
   * We read the return registers on every invocation so
   * readAudioRaw() always sees the freshest counter value without
   * calling any game function.  The game invokes this path on its
   * own timing loops; it fires during playback, during pause, and
   * after resume.
   *
   * v32: only useful when the raw audio path is enabled. With
   * AUDIO_RAW_PATH_ENABLED=false, readAudioRaw() always returns null, so
   * this observer used to rebuild a BigInt and a cache object on every game
   * timing call for no consumer. The hook is not installed at all now.
   */
  if (AUDIO_RAW_PATH_ENABLED) {
    Interceptor.attach(addresses.rawCounter, {
      onLeave() {
        try {
          const lo = this.context.eax >>> 0;
          const hi = this.context.edx >>> 0;
          /*
           * FUN_01332214 returns -1 when its handle lookup fails.  Treat
           * that as "no sample" instead of caching a bogus 64-bit counter.
           */
          if (lo === 0xffffffff && (hi === 0xffffffff || hi === 0)) {
            return;
          }
          const raw = hi === 0
            ? BigInt(lo)
            : (BigInt(hi) << 32n) | BigInt(lo);
          lastAudioPositionCache = {
            raw,
            rawText: raw.toString(),
            wallMs: Date.now(),
          };
        } catch (_) {
          /* best-effort */
        }
      },
    });
  }

  /*
   * v22: FUN_0132ce48(handle) is the game's own __cdecl u32-ms wrapper.
   * Watch every invocation (including the direct probes above) to learn
   * whether the game uses it during playback and what handle it passes.
   * Logging is bounded: first hit, handle change, zero transitions.
   */
  Interceptor.attach(addresses.msWrapper, {
    onEnter() {
      counters.msWrapperCalls += 1;
      let handle = null;
      try {
        handle = ptr(this.context.esp).add(4).readU32();
      } catch (_) {
        counters.msWrapperFailures += 1;
      }
      this.msHandle = handle;
    },
    onLeave() {
      let value = null;
      try {
        value = this.context.eax >>> 0;
      } catch (_) {
        counters.msWrapperFailures += 1;
      }
      if (value === null) {
        return;
      }
      if (value === 0) {
        counters.msWrapperZero += 1;
      }
      const handle = this.msHandle === undefined ? null : this.msHandle;
      if (!msWrapperFirstLogged) {
        msWrapperFirstLogged = true;
        appendLog(
          "ms_wrapper_first",
          `handle=${handle === null ? "?" : handle} ms=${value} ` +
            `from_probe=${msProbeInCall}`,
        );
      } else if (handle !== msWrapperLastHandle) {
        counters.msWrapperHandleChanges += 1;
        const wall = Date.now();
        if (wall - msWrapperHandleLogWallMs >= 500) {
          msWrapperHandleLogWallMs = wall;
          appendLog(
            "ms_wrapper_handle_change",
            `handle=${handle === null ? "?" : handle} ` +
              `prev_handle=${
                msWrapperLastHandle === null ? "?" : msWrapperLastHandle
              } ms=${value} from_probe=${msProbeInCall} ` +
              `changes=${counters.msWrapperHandleChanges}`,
          );
        }
      } else if (
        value === 0 &&
        msWrapperLastMs !== null &&
        msWrapperLastMs > 0 &&
        !msWrapperLastZeroLogged
      ) {
        msWrapperLastZeroLogged = true;
        appendLog(
          "ms_wrapper_zero",
          `handle=${handle === null ? "?" : handle} ` +
            `prev_ms=${msWrapperLastMs} from_probe=${msProbeInCall}`,
        );
      } else if (
        value > 0 &&
        msWrapperLastMs === 0 &&
        msWrapperLastZeroLogged
      ) {
        msWrapperLastZeroLogged = false;
        appendLog(
          "ms_wrapper_restart",
          `handle=${handle === null ? "?" : handle} ` +
            `ms=${value} from_probe=${msProbeInCall}`,
        );
      }
      msWrapperLastMs = value;
      msWrapperLastHandle = handle;
    },
  });

  /*
   * v22: FUN_013eab40 is slot +0x24 of the CriManaSoundAtomEx vtable.
   * __thiscall(this, u64* outMs, u64* outScale): handle at this+0x154,
   * outMs = FUN_0132ce48(handle), outScale = 1000. Record whether the
   * game actually calls it and what it reads back.
   */
  const msTimeGetterListener = MS_TIME_GETTER_OBSERVER
    ? Interceptor.attach(addresses.msTimeGetter, {
    onEnter() {
      counters.msGetterCalls += 1;
      this.msSelf = this.context.ecx;
      this.msHandle = null;
      this.msOutMs = null;
      this.msOutScale = null;
      try {
        this.msHandle = ptr(this.context.ecx).add(0x154).readU32();
      } catch (_) {
        counters.msGetterFailures += 1;
      }
      try {
        this.msOutMs = ptr(ptr(this.context.esp).add(4).readPointer());
      } catch (_) {
        counters.msGetterFailures += 1;
      }
      try {
        this.msOutScale = ptr(ptr(this.context.esp).add(8).readPointer());
      } catch (_) {
        counters.msGetterFailures += 1;
      }
    },
    onLeave() {
      let outMs = null;
      let outScale = null;
      try {
        if (this.msOutMs !== null && !this.msOutMs.isNull()) {
          outMs = Number(this.msOutMs.readU64());
        }
      } catch (_) {
        counters.msGetterFailures += 1;
      }
      try {
        if (this.msOutScale !== null && !this.msOutScale.isNull()) {
          outScale = Number(this.msOutScale.readU64());
        }
      } catch (_) {
        counters.msGetterFailures += 1;
      }
      const handle = this.msHandle === undefined ? null : this.msHandle;
      if (handle === 0xffffffff) {
        counters.msGetterHandleMinusOne += 1;
      }
      if (outMs === 0) {
        counters.msGetterZero += 1;
      }
      const now = Date.now();
      if (!msGetterFirstLogged) {
        msGetterFirstLogged = true;
        appendLog(
          "ms_getter_first",
          `self=${this.msSelf === undefined ? "?" : hex(this.msSelf)} ` +
            `handle=${handle === null ? "?" : handle} ` +
            `out_ms=${outMs === null ? "?" : outMs} ` +
            `out_scale=${outScale === null ? "?" : outScale}`,
        );
      } else if (handle !== msGetterLastHandle) {
        msGetterHandleChanges += 1;
        const wall = Date.now();
        if (wall - msGetterHandleLogWallMs >= 500) {
          msGetterHandleLogWallMs = wall;
          appendLog(
            "ms_getter_handle_change",
            `self=${this.msSelf === undefined ? "?" : hex(this.msSelf)} ` +
              `handle=${handle === null ? "?" : handle} ` +
              `prev_handle=${
                msGetterLastHandle === null ? "?" : msGetterLastHandle
              } out_ms=${outMs === null ? "?" : outMs} ` +
              `changes=${msGetterHandleChanges}`,
          );
        }
      } else if (
        outMs !== null &&
        outMs > 0 &&
        now - msGetterLastProgressWallMs >= 1000
      ) {
        msGetterLastProgressWallMs = now;
        appendLog(
          "ms_getter_progress",
          `handle=${handle === null ? "?" : handle} ` +
            `out_ms=${outMs} out_scale=${
              outScale === null ? "?" : outScale
            } prev_ms=${msGetterLastMs === null ? "?" : msGetterLastMs}`,
        );
      }
      msGetterLastHandle = handle;
      msGetterLastMs = outMs;
      if (outMs !== null && outMs > 0 && msGetterLastProgressWallMs === 0) {
        msGetterLastProgressWallMs = now;
      }
    },
      })
    : null;
  void msTimeGetterListener;
}

/* ---------------------------------------------------------------- *
 * Session lifecycle
 * ---------------------------------------------------------------- */

function startSession(now) {
  sessionActive = true;
  musicObject = null;
  musicObjectLearnedAtMs = 0;
  pauseRequested = false;
  resumeRequested = false;
  resumeRequestReason = "";
  pendingSessionStop = false;
  pendingStopReason = "";
  resumeSync = null;
  lastAudioPositionCache = null;
  /* A fresh session starts with no queued seek and no stale key edge. */
  pendingSeekMs = 0;
  pendingSeekPresses = 0;
  lastSeekTargetS = null;
  seekRunResyncPending = false;
  lastSeekKeyMs = 0;
  runActive = false;
  runObject = null;
  runT = 0;
  runTrainingUsed = false;
  runTrainingArmed = false;
  /*
   * v43: a fresh session must not inherit a stale run boundary.  Leaving
   * lastRunEnd (or the settle stamp) behind let a stop/start on F7 classify
   * the first chart of the new session as a restart of the old one.
   */
  lastRunEnd = null;
  lastRunStartMs = 0;
  trackAttempt = 0;
  trackIndex = 1;
  lastSettleTrack = null;
  pendingRestartRate = null;
  restartKeyWasDown = false;
  restartKeySeenRun = 0;
  restartKeySeenAtMs = 0;
  runState.object = null;
  runState.lastT = 0;
  runState.advancingTicks = 0;
  runState.sinceMs = 0;
  resetAudioPhase();
  msPhaseLastSampleAtMs = 0;
  msWrapperLastMs = null;
  msWrapperLastHandle = null;
  msWrapperFirstLogged = false;
  msWrapperLastZeroLogged = false;
  msWrapperHandleLogWallMs = 0;
  msGetterHandleChanges = 0;
  msGetterLastHandle = null;
  msGetterLastMs = null;
  msGetterFirstLogged = false;
  msGetterLastProgressWallMs = 0;
  msGetterHandleLogWallMs = 0;
  for (const key of Object.keys(counters)) {
    counters[key] = 0;
  }
  appendLog(
    "session_started",
    `mode=scene_gate_thunk probe=44.0 buffered_log=1 frame_gap_watchdog=1 ` +
      `audio_seek=on audio_stop_arg=0x${AUDIO_SEEK_STOP_ARG.toString(16)} ` +
      `audio_seek_probe=music_8c_90_94_98_9c+voice_4c_50_54_58 ` +
      `hotkeys=F8 ` +
      `rate_chain_hooks=off music_write=pitch_id_${MUSIC_PITCH_PARAM_ID} ` +
      `note_flow=constant note_speed_owner=scene_global ` +
      `note_speed_offset=0x${SCENE_NOTE_SPEED.toString(16)} ` +
      `scene_thunk=${hex(addresses.sceneThunk)} ` +
      `scene_body=${hex(addresses.sceneUpdate)} ` +
      `stopwatch_elapsed=${hex(addresses.stopwatchElapsed)} ` +
      `pause_music=${hex(addresses.pauseMusic)} ` +
      `rate_wrapper=${hex(addresses.rateWrapper)} ` +
      `rate_commit=${hex(addresses.rateCommit)} ` +
      `audio_snapshot=${hex(addresses.audioSnapshot)} ` +
      `audio_stop=${hex(addresses.audioStop)} ` +
      `audio_seek_set=${hex(addresses.audioSeekSet)} ` +
      `audio_voice_start=${hex(addresses.audioVoiceStart)} ` +
      `ms_time_getter=${hex(addresses.msTimeGetter)} ` +
      `ms_wrapper=${hex(addresses.msWrapper)} ` +
      `position_reader=${hex(addresses.playbackPosition)} ` +
      `music_position_caller_rva=0x${MUSIC_POSITION_CALLER_RVA.toString(16)} ` +
      `${rateCompact()} ` +
      `object=${pointerOrQuestion(lastSceneObject)} ${foregroundDetail()}`,
  );
}

function finalizeStopSession(reason) {
  const rateAtStop = targetRate;
  if (runActive) {
    endRunOnThread("session_stop");
  }
  /* A stopped session must never leave a training rate behind for later. */
  restoreRateOnThread(`session_stop_${reason}`);
  if (rateAtStop !== 1.0 || targetRate !== 1.0) {
    targetRate = 1.0;
    rateDirty = false;
    appendLog(
      "rate_target_reset",
      `reason=session_stop previous=${formatRate(rateAtStop)}`,
    );
  }
  sessionActive = false;
  trainingPanelVisible = false;
  pendingSessionStop = false;
  pendingStopReason = "";
  pauseRequested = false;
  resumeRequested = false;
  resumeRequestReason = "";
  pendingSeekMs = 0;
  pendingSeekPresses = 0;
  lastSeekTargetS = null;
  seekRunResyncPending = false;
  appendLog(
    "session_stopped",
    `reason=${reason} music_object=${pointerOrQuestion(musicObject)} ` +
      `${musicStateDetail(readMusicState(musicObject))} ` +
      `${countersDetail()} ${foregroundDetail()}`,
  );
}

function stopSession(reason) {
  if (!sessionActive) {
    return;
  }
  if (pauseActive) {
    pendingSessionStop = true;
    pendingStopReason = reason;
    resumeRequested = true;
    resumeRequestReason = `stop_${reason}`;
    appendLog(
      "session_stop_pending",
      `reason=${reason} waiting_for_scene_gate=true ` +
        `${gateDetail(Date.now())} ${countersDetail()}`,
    );
    return;
  }
  finalizeStopSession(reason);
}

/* ---------------------------------------------------------------- *
 * Hotkeys and heartbeat
 * ---------------------------------------------------------------- */

function pollHotkeys() {
  const now = Date.now();
  /*
   * v32 log cadence: buffered lines hit disk at most twice a second with a
   * plain write (no fsync). Urgent events still fsync immediately inside
   * appendLog, so a crash keeps the boundaries and hotkey records.
   */
  if (logPendingLines > 0 && now - lastLogFlushWallMs >= LOG_FLUSH_INTERVAL_MS) {
    flushLog(false);
  }
  /*
   * v44 release: F8 is the only mod hotkey, and it only opens/closes the
   * training panel.  Pause, rate and rate-reset are panel buttons delivered
   * through training_panel_cmd.txt.  The old F1/F2 seek, F6 note dump, F7
   * kill switch, F9/F10/F11 rate and F12 diagnostic keys are gone, so the
   * game keeps every other key to itself.
   */
  const f8Down = (GetAsyncKeyState(VK_F8) & 0x8000) !== 0;
  /*
   * F8 toggles the external training panel instead of pausing directly.
   * Opening the panel while a run is active latches this chart as trained
   * even if no button is ever pressed; the settle rollback hooks consume the
   * latch so the chart's local result is not uploaded.  Pause/resume and the
   * rate buttons live on the panel and arrive through training_panel_cmd.txt.
   */
  if (
    sessionActive &&
    f8Down &&
    !f8WasDown &&
    now - lastF8ActionMs >= KEY_DEBOUNCE_MS
  ) {
    const foreground = foregroundInfo();
    if (!foreground.own) {
      appendLog("f8_ignored", `reason=game_not_foreground ${foregroundDetail()}`);
    } else {
      lastF8ActionMs = now;
      const visible = trainingPanelToggle();
      if (visible && runActive && !runTrainingArmed) {
        runTrainingArmed = true;
        appendLog(
          "training_armed",
          `trigger=panel_open run=${runIndex} ` +
            `object=${pointerOrQuestion(lastSceneObject)} ` +
            `${countersDetail()} ${foregroundDetail()}`,
        );
      }
      appendLog(
        "panel_toggle",
        `visible=${visible} run_active=${runActive} armed=${runTrainingArmed} ` +
          `pause_active=${pauseActive} ${countersDetail()}`,
      );
    }
  }

  /*
   * v43 diagnostic only: remember that the user pressed the game's "2"
   * restart key during this run.  The boundary classifier does not depend
   * on it (settle presence is authoritative); this line is here so the log
   * can prove what the user did during a restart test.
   */
  const restartKeyDown = (GetAsyncKeyState(VK_TWO) & 0x8000) !== 0;
  if (
    sessionActive &&
    runActive &&
    !pauseActive &&
    restartKeyDown &&
    !restartKeyWasDown &&
    now - restartKeySeenAtMs >= KEY_DEBOUNCE_MS &&
    foregroundInfo().own
  ) {
    restartKeySeenRun = runIndex;
    restartKeySeenAtMs = now;
    appendLog(
      "restart_key_seen",
      `run=${runIndex} attempt=${trackAttempt} ` +
        `object=${pointerOrQuestion(lastSceneObject)} ${foregroundDetail()}`,
    );
  }
  restartKeyWasDown = restartKeyDown;

  f8WasDown = f8Down;

  /* Panel IPC: consume button commands, then mirror state to the panel. */
  trainingPanelTick(now);
}

function heartbeat() {
  const now = Date.now();
  lastHeartbeatWallMs = now;
  /*
   * The gate stops ticking once the chart scene is torn down, so nothing else
   * observes the end of a run that was not paused. This check is bookkeeping
   * only: endRunOnThread skips all game calls when no pause is held, so it is
   * safe to run it off the script thread.
   */
  if (runActive && !pauseActive && now - lastSceneAtMs > RUN_IDLE_MS) {
    endRunOnThread("scene_idle");
  }
  if (!sessionActive && !pauseActive) {
    return;
  }
  const object = pauseActive ? pausedSceneObject : lastSceneObject;
  /*
   * v32: during play the heartbeat stays cheap - no sound-tree walk, no note
   * pool walk, no Stopwatch game call - because those are exactly the kind of
   * game-thread work that can show up as a random hitch. They still run while
   * paused, where nothing is judged and the extra cost is invisible.
   */
  const heavyDetail = pauseActive
    ? ` ${observationDetail(object)} ${soundProbeDetail()} ${notePoolDetail(object)}`
    : "";
  appendLog(
    pauseActive ? "pause_heartbeat" : "session_heartbeat",
    `pause_active=${pauseActive} object=${pointerOrQuestion(object)} ` +
      `${stopwatchDetail(readStopwatch(object))} ` +
      `music_object=${pointerOrQuestion(musicObject)} ` +
      `music_age_ms=${musicObjectLearnedAtMs === 0 ? "?" : now - musicObjectLearnedAtMs} ` +
      `${rateCompact()} ` +
      `${noteSpeedDetail(object)} ` +
      `frame_gaps_40=${counters.frameGaps40} ` +
      `frame_gaps_80=${counters.frameGaps80} ` +
      `frame_gaps_huge=${counters.frameGapsHuge} ` +
      `frame_gap_max_ms=${counters.frameGapMaxMs} ` +
      `audio_samples=${audioPhase.samples} ` +
      `pause_age_ms=${pauseActive ? now - pausedAtMs : 0} ` +
      `${gateDetail(now)} ${countersDetail()} ${foregroundDetail()}${heavyDetail}`,
  );

  if (pauseActive && !pauseStalledLogged && now - lastSceneAtMs > 2000) {
    pauseStalledLogged = true;
    appendLog(
      "pause_stalled",
      `reason=no_scene_tick scene_age_ms=${now - lastSceneAtMs} ` +
        `object=${pointerOrQuestion(pausedSceneObject)} ${countersDetail()}`,
    );
  }
}

installSceneGate();
installObservers();
/*
 * Armed from the moment the probe loads. Run detection decides on its own
 * whether training is usable. v44 release: F8 opens/closes the panel and is
 * the only mod hotkey; the session is torn down by the host (stop file) or
 * by the game exiting.
 */
startSession(Date.now());
setInterval(pollHotkeys, POLL_INTERVAL_MS);
setInterval(heartbeat, HEARTBEAT_MS);

appendLog(
  "probe_loaded",
    `version=44.0 release=1 hotkeys=F8 hotkey_f8=panel_toggle ` +
    `restart_detect=settle_absence+same_scene restart_window_ms=${RUN_RESTART_LINK_MS} ` +
    `rate_reset=run_end+panel ` +
    `note_layout=v35_fixed_offsets holder_scan=1 pool_scan=1 seek_item_probe=1 ` +
    `seek=stopwatch_base_plus_audio_voice seek_sign=chart_plus_forward audio_seek=on ` +
    `audio_seek_chain=stop+seek76+new_voice+pitch commit=game_thread ` +
    `mode=scene_gate_thunk+body_freeze+training_rate+note_flow_compensation+music_pitch_cents+voice_pitch_commit+audio_seek+buffered_log+frame_gap_watchdog+periodic_audio_sample_off ` +
    `note_speed_offset=0x${SCENE_NOTE_SPEED.toString(16)} note_flow=constant ` +
    `pitch_unit=cents pitch_cents_per_octave=${PITCH_CENTS_PER_OCTAVE} ` +
    `engine_master=${hex(ENGINE_PITCH_MASTER_VA)} engine_unity=${hex(ENGINE_PITCH_UNITY_VA)} ` +
    `voice_pitch_enable_offset=${VOICE_PITCH_ENABLE} voice_pitch_desc_offset=${VOICE_PITCH_DESC} ` +
    `pause_anchor=settled anchor_reads=${PAUSE_ANCHOR_READS} ` +
    `anchor_settle_ms=${PAUSE_ANCHOR_SETTLE_MS} ` +
    `anchor_extra_ms=${PAUSE_ANCHOR_EXTRA_MS} resume_trace_frames=${RESUME_TRACE_FRAMES} ` +
    `resume_sync=${AUDIO_RAW_PATH_ENABLED ? 1 : 0} ` +
    `resume_sync_min_ms=${RESUME_SYNC_MIN_AUDIO_MS} ` +
    `resume_sync_max_hold_ms=${RESUME_SYNC_MAX_HOLD_MS} ` +
    `audio_position=${hex(addresses.audioPosition)} ` +
    `ms_time_getter=${hex(addresses.msTimeGetter)} ` +
    `ms_wrapper=${hex(addresses.msWrapper)} ` +
    `rate_chain_hooks=off music_write=pitch_id_${MUSIC_PITCH_PARAM_ID} rate_wrapper=${hex(addresses.rateWrapper)} ` +
    `rate_param_write=${hex(addresses.rateParamWrite)} ` +
    `rate_commit=${hex(addresses.rateCommit)} ` +
    `pitch_commit=${hex(addresses.pitchCommit)} ` +
    `voice_head_offset=${MUSIC_VOICE_HEAD} voice_skip_flag_offset=${VOICE_SKIP_FLAG} ` +
    `music_sync_time_flag_offset=${PLAYER_SYNC_TIME_FLAG} ` +
    `audio_snapshot=${hex(addresses.audioSnapshot)} ` +
    `audio_raw_path=${AUDIO_RAW_PATH_ENABLED} ` +
    `audio_rate_sample_ms=${
      AUDIO_RATE_SAMPLE_MS === 0 ? "off" : AUDIO_RATE_SAMPLE_MS
    } ` +
    `audio_phase_sample_ms=${AUDIO_PHASE_SAMPLE_MS} ` +
    `audio_pause_sample_ms=${AUDIO_PAUSE_SAMPLE_MS} ` +
    `rate_range=${formatRate(RATE_MIN)}-${formatRate(RATE_MAX)} rate_step=${formatRate(RATE_STEP)} ` +
    `scene_thunk=${hex(addresses.sceneThunk)} ` +
    `scene_body=${hex(addresses.sceneUpdate)} ` +
    `scene_finish=${hex(addresses.sceneFinish)} ` +
    `scene_party_wait=${hex(addresses.scenePartyWait)} ` +
    `frame=${hex(addresses.frameUpdate)} ` +
    `fixed=${hex(addresses.fixedStep)} ` +
    `clock_body=${hex(addresses.contentClock)} ` +
    `stopwatch_elapsed=${hex(addresses.stopwatchElapsed)} ` +
    `pause_music=${hex(addresses.pauseMusic)} ` +
    `${soundProbeDetail()} ` +
    `pid=${Process.id}`,
);

/* Lets the host confirm the load without tailing the log file. */
try {
  send({ event: "probe_loaded", version: "44.0", pid: Process.id });
} catch (_) {
  /* host-less use (plain frida CLI) is fine without this message */
}

/* ================================================================== *
 * Training panel bridge (v1)
 *
 * F8 toggles trainingPanelVisible.  training-panel.ps1 polls
 * training_panel_state.txt every 60 ms and shows a topmost, no-activate
 * window while visible=1.  Panel buttons append "<seq>|<cmd>|<value>" to
 * training_panel_cmd.txt; this module consumes the new sequence numbers.
 *
 * The panel itself never touches game memory: pause and rate requests reuse
 * the exact same deferred request flags / setTargetRate path the old rate
 * hotkeys used, so the game-thread write points stay unchanged.
 * ================================================================== */

const TRAINING_PANEL_DIR = TRAINING_RUNTIME_DIR;
const TRAINING_PANEL_STATE_PATH =
  TRAINING_PANEL_DIR + "\\training_panel_state.txt";
const TRAINING_PANEL_CMD_PATH =
  TRAINING_PANEL_DIR + "\\training_panel_cmd.txt";
const TRAINING_PANEL_CMD_POLL_MS = 100;
const TRAINING_PANEL_STATE_MS = 250;
const TRAINING_PANEL_STATE_HEARTBEAT_MS = 1000;

function trainingPanelReadText(path) {
  try {
    const file = new File(path, "r");
    try {
      return String(file.readText());
    } finally {
      file.close();
    }
  } catch (error) {
    return null;
  }
}

function trainingPeekArmed() {
  return runTrainingArmed;
}

function trainingClearArmed() {
  runTrainingArmed = false;
}

function trainingPanelStateText(now) {
  return (
    "alive=1" +
    " visible=" + (trainingPanelVisible ? 1 : 0) +
    " active=" + (sessionActive ? 1 : 0) +
    " run=" + runIndex +
    " track=" + trackIndex +
    " attempt=" + trackAttempt +
    " running=" + (runActive ? 1 : 0) +
    " paused=" + (pauseActive ? 1 : 0) +
    " pausing=" + (pauseRequested ? 1 : 0) +
    " resuming=" + (resumeRequested ? 1 : 0) +
    " rate=" + targetRate.toFixed(2) +
    " armed=" + (runTrainingArmed ? 1 : 0) +
    " settles=" + settleCount +
    " pid=" + Process.id +
    " ts=" + now +
    "\n"
  );
}

function trainingPanelWriteState(force) {
  const now = Date.now();
  if (!force && now - trainingPanelLastWriteMs < TRAINING_PANEL_STATE_MS) {
    return;
  }
  const text = trainingPanelStateText(now);
  if (
    !force &&
    text === trainingPanelLastStateText &&
    now - trainingPanelLastWriteMs < TRAINING_PANEL_STATE_HEARTBEAT_MS
  ) {
    return;
  }
  trainingPanelLastWriteMs = now;
  trainingPanelLastStateText = text;
  try {
    const file = new File(TRAINING_PANEL_STATE_PATH, "w");
    try {
      file.write(text);
      file.flush();
    } finally {
      file.close();
    }
  } catch (error) {
    trainingPanelWriteFailures += 1;
  }
}

function trainingPanelToggle() {
  trainingPanelVisible = !trainingPanelVisible;
  trainingPanelWriteState(true);
  return trainingPanelVisible;
}

function trainingPanelPauseToggle() {
  const now = Date.now();
  if (!runActive) {
    appendLog("panel_pause_ignored", "reason=run_inactive");
    return;
  }
  if (pauseActive) {
    resumeRequested = true;
    resumeRequestedAtMs = now;
    resumeRequestReason = "panel";
    appendLog(
      "panel_resume_request",
      `object=${pointerOrQuestion(pausedSceneObject)} ${countersDetail()}`,
    );
    return;
  }
  if (pauseRequested) {
    appendLog(
      "panel_pause_ignored",
      `reason=already_requested age_ms=${now - pauseRequestedAtMs}`,
    );
    return;
  }
  pauseRequested = true;
  pauseRequestedAtMs = now;
  /* The pause transition must not be mistaken for a frame gap. */
  lastClockLeaveWallMs = 0;
  if (!runTrainingArmed) {
    runTrainingArmed = true;
  }
  appendLog(
    "panel_pause_request",
    `object=${pointerOrQuestion(lastSceneObject)} ${gateDetail(now)} ` +
      `${countersDetail()}`,
  );
}

function trainingPanelApplyCommand(cmd, value) {
  if (cmd === "pause") {
    trainingPanelPauseToggle();
  } else if (cmd === "rate") {
    if (runActive) {
      setTargetRate(targetRate + value, "panel_rate");
    } else {
      appendLog("panel_rate_ignored", "reason=run_inactive");
    }
  } else if (cmd === "rate_reset") {
    if (runActive) {
      setTargetRate(1.0, "panel_rate_reset");
    } else {
      appendLog("panel_rate_ignored", "reason=run_inactive");
    }
  } else {
    appendLog("panel_command_unknown", `cmd=${cmd}`);
    return;
  }
  appendLog(
    "panel_command",
    `cmd=${cmd} value=${value} run_active=${runActive} ` +
      `armed=${runTrainingArmed} ${rateCompact()}`,
  );
}

function trainingPanelTick(now) {
  if (now - trainingPanelLastCmdPollMs >= TRAINING_PANEL_CMD_POLL_MS) {
    trainingPanelLastCmdPollMs = now;
    const text = trainingPanelReadText(TRAINING_PANEL_CMD_PATH);
    if (text !== null) {
      if (text.length < trainingPanelLastCmdChars) {
        /* The panel restarted and truncated its command log. */
        trainingPanelLastCmdSeq = 0;
      }
      trainingPanelLastCmdChars = text.length;
      let lines = text.split(/\r?\n/);
      /* Ignore a trailing partial line while the panel is still writing. */
      if (lines.length > 0 && lines[lines.length - 1].length !== 0) {
        lines = lines.slice(0, -1);
      }
      for (const raw of lines) {
        const line = raw.trim();
        if (line.length === 0) {
          continue;
        }
        const parts = line.split("|");
        if (parts.length < 2) {
          continue;
        }
        const seq = Number.parseInt(parts[0], 10);
        if (!Number.isInteger(seq) || seq <= trainingPanelLastCmdSeq) {
          continue;
        }
        trainingPanelLastCmdSeq = seq;
        const value = Number.parseFloat(
          parts.length > 2 ? parts[2] : "0",
        );
        trainingPanelApplyCommand(
          parts[1].trim(),
          Number.isFinite(value) ? value : 0,
        );
      }
    }
  }
  trainingPanelWriteState(false);
}

/* ================================================================== *
 * Settle rollback (validated B plan, now driven by runTrainingArmed)
 *
 * Hook points and the rollback order are unchanged from
 * settle_rollback_probe.js, which passed the manual void_tracks test:
 *   1) FUN_00b2a000 onEnter snapshots the playlog sentinel/tail/count and
 *      the last-played block;
 *   2) 0x00b2a0ff snapshots the 0x30-byte music-detail entry before any
 *      detail write;
 *   3) FUN_00b218a0 onEnter (settle caller only) nulls arg2 so no recent
 *      rating row is inserted;
 *   4) FUN_00b2a000 onLeave writes the detail entry, playlog sentinel and
 *      count back, then clears the per-run latch.
 * A voided playlog node is left orphaned on the heap (~0xE0 bytes).
 * ================================================================== */
(function installTrainingVoidRollback() {
  const IMAGE_BASE = 0x400000;
  const SETTLE_VA = 0x00b2a000;
  const DETAIL_VA = 0x00b2a0ff;
  const RECENT_VA = 0x00b218a0;
  const RECENT_RET_VA = 0x00b224ad;
  const RECENT_SETTLE_RET_VA = 0x00b2a46e;
  const RECENT_SETTLE_RET_RVA = RECENT_SETTLE_RET_VA - IMAGE_BASE;
  const PLAYLOG_APPEND_VA = 0x00af4b40;

  const SETTLE_PROLOGUE = [
    0x55, 0x8d, 0xac, 0x24, 0x5c, 0xfb, 0xff, 0xff, 0x81, 0xec, 0xa4, 0x04,
    0x00, 0x00,
  ];
  const DETAIL_INSN = [0xff, 0x75, 0xac];
  const RECENT_EPILOGUE = [0xc2, 0x08, 0x00];

  const UD_MODE = 0x2c;
  const UD_PLAYLOG_HEAD = 0x2c4c;
  const UD_PLAYLOG_COUNT = 0x2c50;
  const UD_RECENT_HEAD = 0x2c14;
  const UD_DERIVED_HEAD = 0x2dd8;
  /* RatingManager is userData + 0x2758; FUN_00b218a0 writes +0x190. */
  const UD_RATING_VALUE = 0x28e8;
  const UD_LASTPLAYED_BASE = 0x14d8;
  const UD_LASTPLAYED_LEN = 0x30;
  const UD_LASTPLAYED_FIELDS = [0x14e8, 0x14ec, 0x14f0, 0x14f8];

  const DETAIL_ENTRY_SIZE = 0x30;
  const HEAD_SAMPLE_BYTES = 0x40;
  const MAX_LOG_LINES = 4000;

  const VOID_LOG_PATH = TRAINING_RUNTIME_DIR + "\\training_void.log";

  const DETAIL_U32_FIELDS = [
    [0x08, "plays"],
    [0x0c, "scoreMax"],
    [0x10, "rank"],
    [0x14, "best14"],
    [0x18, "best18"],
    [0x1c, "best1c"],
    [0x24, "best24"],
    [0x2c, "perfect"],
  ];
  const DETAIL_U8_FIELDS = [
    [0x04, "first"],
    [0x05, "played"],
    [0x20, "clear"],
    [0x21, "flag21"],
  ];

  const gameModule = Process.getModuleByName("chusanApp.exe");

  function va(value) {
    return gameModule.base.add(value - IMAGE_BASE);
  }

  function rvaOf(address) {
    try {
      const delta = ptr(address).sub(gameModule.base);
      return "0x" + delta.toString(16);
    } catch (error) {
      return "<invalid>";
    }
  }

  function hex(value) {
    try {
      return ptr(value).toString();
    } catch (error) {
      return "<invalid>";
    }
  }

  function hexBytes(bytes) {
    if (bytes === null) {
      return "<null>";
    }
    let out = "";
    for (let index = 0; index < bytes.length; index += 1) {
      out += bytes[index].toString(16).padStart(2, "0");
    }
    return out;
  }

  let logHandle = null;
  let logBuffer = [];
  let loggedLines = 0;

  function flushLog() {
    if (logBuffer.length === 0) {
      return;
    }
    const text = logBuffer.join("");
    logBuffer = [];
    try {
      if (logHandle === null) {
        logHandle = new File(VOID_LOG_PATH, "a");
      }
      logHandle.write(text);
      logHandle.flush();
    } catch (error) {
      try {
        if (logHandle !== null) {
          logHandle.close();
        }
      } catch (closeError) {
        /* best effort */
      }
      logHandle = null;
      console.log("[TRAINING-VOID] log_write_failed " + error);
    }
  }

  function log(event, detail) {
    if (loggedLines >= MAX_LOG_LINES) {
      return;
    }
    loggedLines += 1;
    logBuffer.push(
      new Date().toISOString() +
        " event=" +
        event +
        " pid=" +
        Process.id +
        " base=" +
        hex(gameModule.base) +
        " detail=" +
        (detail === undefined || detail === null ? "" : detail) +
        "\n",
    );
    if (logBuffer.length >= 8) {
      flushLog();
    }
  }

  function readBytes(address, length) {
    try {
      const buffer = ptr(address).readByteArray(length);
      if (buffer === null) {
        return null;
      }
      return new Uint8Array(buffer);
    } catch (error) {
      return null;
    }
  }

  function readU8(address) {
    try {
      return ptr(address).readU8();
    } catch (error) {
      return null;
    }
  }

  function readU32(address) {
    try {
      return ptr(address).readU32() >>> 0;
    } catch (error) {
      return null;
    }
  }

  function writeU32(address, value) {
    try {
      ptr(address).writeU32(value >>> 0);
      return true;
    } catch (error) {
      return false;
    }
  }

  function writeBytes(address, bytes) {
    if (bytes === null || bytes === undefined) {
      return false;
    }
    let buffer = null;
    if (bytes instanceof ArrayBuffer) {
      buffer = bytes;
    } else {
      const view = new Uint8Array(bytes.buffer, bytes.byteOffset, bytes.byteLength);
      buffer =
        view.byteOffset === 0 && view.byteLength === view.buffer.byteLength
          ? view.buffer
          : view.slice().buffer;
    }
    try {
      ptr(address).writeByteArray(buffer);
      return true;
    } catch (error) {
      return false;
    }
  }

  function diffBytes(before, after, baseLabel) {
    if (before === null || after === null) {
      return baseLabel + "=unreadable";
    }
    const changes = [];
    const limit = Math.min(before.length, after.length);
    let index = 0;
    while (index < limit) {
      if (before[index] === after[index]) {
        index += 1;
        continue;
      }
      const start = index;
      while (index < limit && before[index] !== after[index]) {
        index += 1;
      }
      changes.push(
        "+" +
          start.toString(16) +
          ":" +
          hexBytes(before.slice(start, index)) +
          "->" +
          hexBytes(after.slice(start, index)),
      );
    }
    if (changes.length === 0) {
      return baseLabel + "=same";
    }
    return baseLabel + "=" + changes.join("|");
  }

  function describeEntryFields(bytes) {
    if (bytes === null) {
      return "entry=unreadable";
    }
    const parts = [];
    for (const [offset, name] of DETAIL_U32_FIELDS) {
      let value = null;
      if (offset + 4 <= bytes.length) {
        value =
          (bytes[offset] |
            (bytes[offset + 1] << 8) |
            (bytes[offset + 2] << 16) |
            (bytes[offset + 3] << 24)) >>>
          0;
      }
      parts.push(name + ":" + value);
    }
    for (const [offset, name] of DETAIL_U8_FIELDS) {
      parts.push(name + ":" + (offset < bytes.length ? bytes[offset] : null));
    }
    return parts.join(",");
  }

  function matches(address, expected) {
    const actual = readBytes(address, expected.length);
    if (actual === null) {
      return false;
    }
    for (let index = 0; index < expected.length; index += 1) {
      if (actual[index] !== expected[index]) {
        return false;
      }
    }
    return true;
  }

  const settleAddress = va(SETTLE_VA);
  const detailAddress = va(DETAIL_VA);
  const recentAddress = va(RECENT_VA);
  const playlogAppendAddress = va(PLAYLOG_APPEND_VA);

  const fatal = [];
  if (!matches(settleAddress, SETTLE_PROLOGUE)) {
    fatal.push(
      "settle_prologue_mismatch:" + hexBytes(readBytes(settleAddress, 14)),
    );
  }
  if (!matches(detailAddress, DETAIL_INSN)) {
    fatal.push("detail_insn_mismatch:" + hexBytes(readBytes(detailAddress, 3)));
  }
  if (!matches(va(RECENT_RET_VA), RECENT_EPILOGUE)) {
    fatal.push(
      "recent_epilogue_mismatch:" + hexBytes(readBytes(va(RECENT_RET_VA), 3)),
    );
  }
  if (readU8(playlogAppendAddress) !== 0x55) {
    fatal.push(
      "playlog_append_prologue_mismatch:" +
        hexBytes(readBytes(playlogAppendAddress, 1)),
    );
  }

  log(
    "training_void_loaded",
    "trigger=panel_latch_latch" +
      " fatal=" + (fatal.length === 0 ? "-" : fatal.join(";")) +
      " settle=" + hex(settleAddress) +
      " detail=" + hex(detailAddress) +
      " recent=" + hex(recentAddress) +
      " append=" + hex(playlogAppendAddress),
  );

  if (fatal.length > 0) {
    log("settle_rollback_aborted", "reason=" + fatal.join(";"));
    flushLog();
    throw new Error("training void signature mismatch: " + fatal.join(";"));
  }

  let current = null;
  let settleSeq = 0;
  let recentObserved = 0;
  let appendObserved = 0;
  let restoreFailures = 0;

  function snapshotLastPlayed(userData) {
    return {
      block: readBytes(
        ptr((userData + UD_LASTPLAYED_BASE) >>> 0),
        UD_LASTPLAYED_LEN,
      ),
      fields: UD_LASTPLAYED_FIELDS.map((offset) =>
        readU32(ptr((userData + offset) >>> 0)),
      ),
    };
  }

  function describeLastPlayed(snapshot) {
    const parts = [];
    for (let index = 0; index < UD_LASTPLAYED_FIELDS.length; index += 1) {
      parts.push(
        "+0x" +
          UD_LASTPLAYED_FIELDS[index].toString(16) +
          ":" +
          snapshot.fields[index],
      );
    }
    return parts.join(",");
  }

  Interceptor.attach(settleAddress, {
    onEnter() {
      try {
        const userData = this.context.ecx >>> 0;
        const stack = this.context.esp >>> 0;
        const track = readU32(ptr((stack + 4) >>> 0));
        const key = readU32(ptr((stack + 8) >>> 0));
        const armed = trainingPeekArmed();
        const state = {
          seq: (settleSeq += 1),
          userData,
          track,
          key,
          musicId: key === null ? null : readU32(ptr(key)),
          difficultyByte: key === null ? null : readU8(ptr((key + 4) >>> 0)),
          mode: readU32(ptr((userData + UD_MODE) >>> 0)),
          playlogHead: readU32(ptr((userData + UD_PLAYLOG_HEAD) >>> 0)),
          playlogPrev: null,
          playlogFirst: null,
          playlogCount: readU32(ptr((userData + UD_PLAYLOG_COUNT) >>> 0)),
          lastPlayed: snapshotLastPlayed(userData),
          recentHead: readBytes(
            ptr((userData + UD_RECENT_HEAD) >>> 0),
            HEAD_SAMPLE_BYTES,
          ),
          derivedHead: readBytes(
            ptr((userData + UD_DERIVED_HEAD) >>> 0),
            HEAD_SAMPLE_BYTES,
          ),
          ratingBefore: readU32(ptr((userData + UD_RATING_VALUE) >>> 0)),
          node: null,
          entry: null,
          entryBefore: null,
          recentNulled: false,
          entryPrerestored: false,
          appendRet: null,
          armed,
        };
        if (state.playlogHead !== null) {
          state.playlogFirst = readU32(ptr(state.playlogHead));
          state.playlogPrev = readU32(ptr((state.playlogHead + 4) >>> 0));
        }
        /*
         * v43: a settle is the proof that this run was a completed track.
         * The run tracker reads these fields when the next run begins.
         */
        settleCount += 1;
        lastSettleAtMs = Date.now();
        /*
         * v43.3: the settle's first stack argument is the in-match track
         * (1..3).  Trust it over the prediction and refresh the panel now.
         */
        if (track !== null && track >= 1 && track <= 3) {
          if (trackIndex !== track) {
            log(
              "track_corrected",
              "t=" + state.seq + " from=" + trackIndex + " to=" + track,
            );
          }
          trackIndex = track;
          lastSettleTrack = track;
          trainingPanelWriteState(true);
        }
        lastSettleMusicId = state.musicId;
        lastSettleDifficulty = state.difficultyByte;
        current = state;
        log(
          "settle_enter",
          "t=" + state.seq +
            " user=" + hex(userData) +
            " track=" + track +
            " music=" + state.musicId +
            " diff=" + state.difficultyByte +
            " umode=" + state.mode +
            " settle_count=" + settleCount +
            " rating=" + state.ratingBefore +
            " count=" + state.playlogCount +
            " head=" +
            (state.playlogHead === null
              ? "null"
              : "0x" + state.playlogHead.toString(16)) +
            " armed=" + state.armed,
        );
        log(
          "settle_enter_lastplayed",
          "t=" + state.seq +
            " fields=" + describeLastPlayed(state.lastPlayed) +
            " block=" + hexBytes(state.lastPlayed.block),
        );
      } catch (error) {
        log("settle_enter_error", String(error));
      }
    },

    onLeave(retval) {
      try {
        const state = current;
        current = null;
        if (state === null) {
          log("settle_leave_without_enter", "ret=" + hex(retval));
          return;
        }
        const userData = state.userData;
        const countAfter = readU32(ptr((userData + UD_PLAYLOG_COUNT) >>> 0));
        const headAfter = readU32(ptr((userData + UD_PLAYLOG_HEAD) >>> 0));
        const prevAfter =
          headAfter === null ? null : readU32(ptr((headAfter + 4) >>> 0));
        const firstAfter =
          headAfter === null ? null : readU32(ptr(headAfter));
        const lastPlayedAfter = snapshotLastPlayed(userData);
        const entryAfter =
          state.entry === null
            ? null
            : readBytes(ptr(state.entry), DETAIL_ENTRY_SIZE);
        const recentAfter = readBytes(
          ptr((userData + UD_RECENT_HEAD) >>> 0),
          HEAD_SAMPLE_BYTES,
        );
        const derivedAfter = readBytes(
          ptr((userData + UD_DERIVED_HEAD) >>> 0),
          HEAD_SAMPLE_BYTES,
        );

        log(
          "settle_leave",
          "t=" + state.seq +
            " track=" + state.track +
            " music=" + state.musicId +
            " diff=" + state.difficultyByte +
            " count=" + state.playlogCount + "->" + countAfter +
            " head=" +
            (state.playlogHead === null
              ? "null"
              : "0x" + state.playlogHead.toString(16)) +
            "->" + (headAfter === null ? "null" : "0x" + headAfter.toString(16)) +
            " prev=" +
            (state.playlogPrev === null
              ? "null"
              : "0x" + state.playlogPrev.toString(16)) +
            "->" + (prevAfter === null ? "null" : "0x" + prevAfter.toString(16)) +
            " first=" +
            (state.playlogFirst === null
              ? "null"
              : "0x" + state.playlogFirst.toString(16)) +
            "->" +
            (firstAfter === null ? "null" : "0x" + firstAfter.toString(16)) +
            " armed=" + state.armed +
            " recent_nulled=" + state.recentNulled +
            " entry=" + (state.entry === null ? "none" : rvaOf(state.entry)) +
            " ret=" + hex(retval),
        );
        log(
          "settle_leave_entry_diff",
          "t=" + state.seq +
            " " + diffBytes(state.entryBefore, entryAfter, "entry") +
            " before_fields=" + describeEntryFields(state.entryBefore) +
            " after_fields=" + describeEntryFields(entryAfter) +
            " before=" + hexBytes(state.entryBefore) +
            " after=" + hexBytes(entryAfter),
        );
        log(
          "settle_leave_recent_diff",
          "t=" + state.seq +
            " " + diffBytes(state.recentHead, recentAfter, "recent") +
            " before=" + hexBytes(state.recentHead) +
            " after=" + hexBytes(recentAfter),
        );
        log(
          "settle_leave_derived_diff",
          "t=" + state.seq +
            " " + diffBytes(state.derivedHead, derivedAfter, "derived") +
            " before=" + hexBytes(state.derivedHead) +
            " after=" + hexBytes(derivedAfter),
        );
        log(
          "settle_leave_lastplayed",
          "t=" + state.seq +
            " before=" + describeLastPlayed(state.lastPlayed) +
            " after=" + describeLastPlayed(lastPlayedAfter) +
            " blockdiff=" +
            diffBytes(state.lastPlayed.block, lastPlayedAfter.block, "lp"),
        );

        if (state.armed) {
          const head = state.playlogHead;
          const oldTail = state.playlogPrev;
          let ok = true;
          if (state.entry !== null && state.entryBefore !== null) {
            const entryOk = writeBytes(ptr(state.entry), state.entryBefore);
            const entryFixed = readBytes(ptr(state.entry), DETAIL_ENTRY_SIZE);
            if (!entryOk) {
              ok = false;
            }
            log(
              "settle_enforce_entry_restore",
              "t=" + state.seq +
                " wrote=" + entryOk +
                " " + diffBytes(state.entryBefore, entryFixed, "entry") +
                " after=" + hexBytes(entryFixed),
            );
          } else {
            ok = false;
            log(
              "settle_enforce_entry_restore",
              "t=" + state.seq + " missing_snapshot",
            );
          }
          const sane =
            head !== null &&
            oldTail !== null &&
            (oldTail === head || oldTail > 0x10000);
          if (sane) {
            ok = writeU32(ptr(oldTail), head) && ok;
            ok = writeU32(ptr((head + 4) >>> 0), oldTail) && ok;
            ok =
              writeU32(
                ptr((userData + UD_PLAYLOG_COUNT) >>> 0),
                state.playlogCount,
              ) && ok;
            ok = writeU32(ptr((userData + UD_PLAYLOG_HEAD) >>> 0), head) && ok;
          } else {
            ok = false;
          }
          for (let index = 0; index < UD_LASTPLAYED_FIELDS.length; index += 1) {
            const value = state.lastPlayed.fields[index];
            if (value === null) {
              ok = false;
              continue;
            }
            ok =
              writeU32(
                ptr((userData + UD_LASTPLAYED_FIELDS[index]) >>> 0),
                value,
              ) && ok;
          }
          if (!ok) {
            restoreFailures += 1;
          }
          const countFixed = readU32(
            ptr((userData + UD_PLAYLOG_COUNT) >>> 0),
          );
          const prevFixed =
            head === null ? null : readU32(ptr((head + 4) >>> 0));
          const firstFixed =
            head === null ? null : readU32(ptr(head));
          log(
            "settle_enforce_restore",
            "t=" + state.seq +
              " ok=" + ok +
              " count_now=" + countFixed +
              " head_first_now=" +
              (firstFixed === null ? "null" : "0x" + firstFixed.toString(16)) +
              " head_prev_now=" +
              (prevFixed === null ? "null" : "0x" + prevFixed.toString(16)) +
              " old_tail=" +
              (oldTail === null ? "null" : "0x" + oldTail.toString(16)) +
              " append_node=" +
              (state.appendRet === null ? "null" : state.appendRet) +
              " sane=" + sane +
              " failures=" + restoreFailures,
          );
          trainingClearArmed();
          log(
            "training_latch_cleared",
            "t=" + state.seq + " track=" + state.track + " ok=" + ok,
          );
        }
      } catch (error) {
        log("settle_leave_error", String(error));
      }
    },
  });

  Interceptor.attach(detailAddress, {
    onEnter() {
      try {
        const state = current;
        if (state === null) {
          return;
        }
        const esi = this.context.esi >>> 0;
        const ebx = this.context.ebx >>> 0;
        const node = (esi - 0x14) >>> 0;
        if (ebx % 6 !== 0 || ebx / 6 > 15) {
          log("detail_entry_anomaly", "t=" + state.seq + " ebx=" + ebx);
          return;
        }
        const difficultyIndex = ebx / 6;
        const entry = (esi + ebx * 8) >>> 0;
        const entryBefore = readBytes(ptr(entry), DETAIL_ENTRY_SIZE);
        if (entryBefore === null) {
          log(
            "detail_entry_anomaly",
            "t=" + state.seq + " entry=" + hex(entry) + " unreadable",
          );
          return;
        }
        state.node = node;
        state.difficulty = difficultyIndex;
        state.entry = entry;
        state.entryBefore = entryBefore;
        log(
          "detail_entry_snapshot",
          "t=" + state.seq +
            " node=" + hex(node) +
            " node_rva=" + rvaOf(node) +
            " diff_index=" + difficultyIndex +
            " key_diff=" + state.difficultyByte +
            " entry=" + hex(entry) +
            " entry_node_off=0x" + (ebx * 8 + 0x14).toString(16) +
            " fields=" + describeEntryFields(state.entryBefore) +
            " bytes=" + hexBytes(state.entryBefore),
        );
      } catch (error) {
        log("detail_entry_error", String(error));
      }
    },
  });

  Interceptor.attach(recentAddress, {
    onEnter() {
      try {
        const stack = this.context.esp >>> 0;
        const arg1 = readU32(ptr((stack + 4) >>> 0));
        const arg2 = readU32(ptr((stack + 8) >>> 0));
        const callerRva = rvaOf(this.returnAddress);
        const state = current;
        recentObserved += 1;
        /*
         * v43.3: the rating rebuild runs inside the settle, BEFORE
         * FUN_00b2a000 returns.  It reads the music-detail table (including
         * the entry the settle just raised), so merely restoring that entry
         * on settle leave is too late: the result screen already saw the
         * phantom rating.  Put the pre-settle entry back on entry of the
         * rebuild so it sees an unplayed/original chart; the settle-leave
         * restore then stays as a safety net.
         */
        if (
          state !== null &&
          state.armed &&
          !state.entryPrerestored &&
          state.entry !== null &&
          state.entryBefore !== null
        ) {
          const preOk = writeBytes(ptr(state.entry), state.entryBefore);
          state.entryPrerestored = preOk;
          if (!preOk) {
            restoreFailures += 1;
          }
          log(
            "rating_entry_prerestore",
            "t=" + state.seq +
              " wrote=" + preOk +
              " " +
              diffBytes(
                state.entryBefore,
                readBytes(ptr(state.entry), DETAIL_ENTRY_SIZE),
                "entry",
              ),
          );
        }
        if (
          recentObserved <= 40 ||
          (state !== null && state.armed)
        ) {
          log(
            "recent_enter",
            "t=" + (state === null ? "-" : state.seq) +
              " n=" + recentObserved +
              " arg1=" + (arg1 === null ? "null" : "0x" + arg1.toString(16)) +
              " arg2=" + (arg2 === null ? "null" : "0x" + arg2.toString(16)) +
              " caller=" + callerRva,
          );
        }
        if (
          state !== null &&
          state.armed &&
          callerRva === "0x" + RECENT_SETTLE_RET_RVA.toString(16) &&
          state.entry !== null &&
          state.entryBefore !== null
        ) {
          const nulled = writeU32(ptr((stack + 8) >>> 0), 0);
          if (!nulled) {
            restoreFailures += 1;
          }
          state.recentNulled = nulled;
          log(
            "recent_enforce",
            "t=" + state.seq +
              " arg2_nulled=" + nulled +
              " failures=" + restoreFailures,
          );
        }
        if (state !== null && state.armed) {
          log(
            "rating_rebuild_enter",
            "t=" + state.seq +
              " value=" +
              readU32(ptr((state.userData + UD_RATING_VALUE) >>> 0)) +
              " before=" + state.ratingBefore +
              " prerestored=" + state.entryPrerestored,
          );
        }
      } catch (error) {
        log("recent_enter_error", String(error));
      }
    },
    onLeave() {
      try {
        const state = current;
        if (state === null || !state.armed) {
          return;
        }
        const value = readU32(
          ptr((state.userData + UD_RATING_VALUE) >>> 0),
        );
        log(
          "rating_rebuild_leave",
          "t=" + state.seq +
            " value=" + value +
            " before=" + state.ratingBefore +
            " delta=" +
            (value === null || state.ratingBefore === null
              ? "?"
              : value - state.ratingBefore),
        );
      } catch (error) {
        log("rating_rebuild_leave_error", String(error));
      }
    },
  });

  Interceptor.attach(playlogAppendAddress, {
    onEnter() {
      try {
        const stack = this.context.esp >>> 0;
        const head = readU32(ptr((stack + 4) >>> 0));
        const oldTail = readU32(ptr((stack + 8) >>> 0));
        const record = readU32(ptr((stack + 12) >>> 0));
        appendObserved += 1;
        const state = current;
        if (
          appendObserved <= 40 ||
          (state !== null && state.armed)
        ) {
          log(
            "append_enter",
            "t=" + (state === null ? "-" : state.seq) +
              " n=" + appendObserved +
              " head=" + (head === null ? "null" : "0x" + head.toString(16)) +
              " old_tail=" +
              (oldTail === null ? "null" : "0x" + oldTail.toString(16)) +
              " record=" +
              (record === null ? "null" : "0x" + record.toString(16)) +
              " caller=" + rvaOf(this.returnAddress),
          );
        }
      } catch (error) {
        log("append_enter_error", String(error));
      }
    },
    onLeave(retval) {
      try {
        const state = current;
        if (state !== null) {
          state.appendRet = retval.toString();
        }
        if (
          appendObserved <= 40 ||
          (state !== null && state.armed)
        ) {
          log(
            "append_leave",
            "t=" + (state === null ? "-" : state.seq) +
              " n=" + appendObserved +
              " ret=" + retval,
          );
        }
      } catch (error) {
        log("append_leave_error", String(error));
      }
    },
  });

  setInterval(flushLog, 2000);
  log("settle_rollback_hooks_ready", "enforce=latch");
  flushLog();
})();

