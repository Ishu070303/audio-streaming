Build a real time audio streaming simulator  with a vanilla JS web app (no framework, no backend , no build tools) that simualtes a medical deivce streaming pipeline. Must run by just opening index.html in the browswer. 

the scenario: A medical device captures physiological signals  and renders them as live audio ( like a digital stethoscope). data arrives as a continous stream and must play back in real time with no gaps and glitches.this app simulates that pipelin using a local audio file insteead of a real device.

Required architecture - two fully decoupled pieces: 
1. AudioSource class - src/audioSource.js pretends to be a network source. Loads a local audio file via fetch AudioContext.decodeAudioClass, slices the decoded AudioBuffer into fixed duration chunks (defualt 100 ms ) and emit each chunk through and onChunck(callback) registration method using setTimeout to simulate real time arrival intervals. Support an optional jitter config { min, max} in ms that add a random extra delay before emmitting each chunk, to simulate networks jitter. Include start and end  methods Handle the case where total samples is not and exact multiple of chunk size 

2. StreamingPlayer class - inside the src/streamingSource.js
knows nothing about where the chunk are coming from, only recieves them via enqueuChunk(chunk). before do the buffer of first N chunck( take defualt 3 ) before starting playback. this jitter buffer absorbs minor arrival delays. Once the plyback starts, schedule each chunk using AudioBufferSourcenode with sample accurate timing via  audioContext.currentTime plus a running nextStartTime counter- this is not a settimeout or date.now() since those drift and aren't accurate enough for gapless audio. if the queeue runs dry and readl stall occurs , insert a short file silence buffer  instead of a glitching or cashing, and report it as an
"underrun" via callback . Expose onBufferLeaveChange  and onUnderrun callback for the UI .

These two classes must only communicate each other through the chunk callback interface never reach into other's internals. the goal is that swapping AudioSorce for a real websockets based source later required zero changes to StreamingPlayer. 

UI (index.html + style.css + src/main.js):
Start stop button , a checkbox to toggle jitter simulation on/off, and a live status panel showing chunks recived , current buffer level, underrun count, and stream status style it as a dark mode technical dashboard clean and readable, monospace for stats/logs, include a small scorablle event log. 

Points to focus: 
AudioContext must be created and resumes insde the start button click handler, not on the page load, browser block audio before a user gesture.

Assets: 
bundle a short local audio file in the assets/ for the app to load (synthesize a simple tone/ wav if no file is availiable ).

