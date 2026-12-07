// Builds the processed camera stream. Every camera frame goes through
// engine.onFrame(), which returns it untouched (normal), or returns a rendered
// frame (dust effect / the room without you).

let nextPipeId = 1;

function wrapVideoTrack(source, engine) {
  const processor = new MediaStreamTrackProcessor({ track: source });
  const generator = new MediaStreamTrackGenerator({ kind: 'video' });
  const pipe = { id: nextPipeId++, lastSeen: 0 };
  engine.addPipe(pipe);

  const transformer = new TransformStream({
    transform(frame, controller) {
      let out = null;
      try {
        out = engine.onFrame(frame, pipe);
      } catch (e) {
        console.warn('[Vanishify] frame failed', e);
        // Never leak the real camera while hidden: drop the frame instead, the
        // call keeps showing the last good one.
        out = engine.isHidden() ? null : frame;
      }
      if (out !== frame) frame.close();
      if (out) controller.enqueue(out);
    },
  });

  // The page-world hook stops the camera when the site stops the processed
  // track, which ends this pipe. If the pipe breaks any other way (the site
  // handed the track to a worker and stopped it there), release the camera
  // here so its light does not stay on.
  const finish = () => {
    engine.removePipe(pipe);
    if (source.readyState !== 'ended') source.stop();
  };
  processor.readable.pipeThrough(transformer).pipeTo(generator.writable).then(finish, finish);

  return generator;
}

// stream: the raw getUserMedia stream. Returns a new stream with the same
// audio tracks and processed video tracks, in the same order.
export function wrapStream(stream, engine) {
  return new MediaStream([
    ...stream.getAudioTracks(),
    ...stream.getVideoTracks().map((track) => wrapVideoTrack(track, engine)),
  ]);
}
