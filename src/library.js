// The library that ships with the app: whole scenes (the look, the colour, the glass, the lights and the
// camera), each as its link's text (what follows # in the address bar) and a small picture. To add one, paste
// its link here and put its picture in src/library (app.snapshot in the dev console makes it).
export const library = [
  // The cube as the live app shows it: the rebound look in dusk (pureart-xyz.vercel.app/#colour=dusk&…).
  {
    name: 'cube',
    link: 'colour=dusk&motion=rebound&brightness=0.55&shadows=0.45&grain=0.52',
    picture: new URL('./library/cube.webp', import.meta.url).href,
  },
  {
    name: 'delta',
    link: 'colour=g%3Affffff%400%7E90%2C5a89a1%4052%2C3b637e%4066%2C204058%4084%2C2c2b2d%40100&motion=rebound&speed=0.37&flow=0.49&twist=0.75&escape=0.94&shape=triangle&edges=%23cccccc&brightness=0.55&shadows=0.45&lamp=0.38&grain=0.33&view=front&spin=0',
    picture: new URL('./library/delta.webp', import.meta.url).href,
  },
];
