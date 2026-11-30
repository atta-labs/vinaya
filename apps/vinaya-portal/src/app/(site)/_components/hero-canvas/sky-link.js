/* What ties the pinned sky (sky-scene.js) to the hero's scene (hero-scene.js) while a hero stands over it: the hero's
   camera and its clock, so both draw the same points in the same places and the hero can fade out over the sky with
   nothing in the sky moving. `pinned` is how many screens the hero's scene stays pinned as the page scrolls on: the
   sky starts to sink only after that. Empty when no such hero is mounted. */
export const skyLink = { camera: null, time: 0, pinned: 0 }
