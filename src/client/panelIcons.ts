/*!
 * VS Code Codicons, agent (U+EC67), © Microsoft Corporation.
 * https://github.com/microsoft/vscode-codicons · https://creativecommons.org/licenses/by/4.0/
 * Converted from the font to an SVG path, using the sidebar's text color.
 *
 * Tabler Icons: feather, cube, keyboard, activity, rotate-clockwise.
 * https://github.com/tabler/tabler-icons
 * MIT License
 *
 * Copyright (c) 2020-2026 Paweł Kuna
 *
 * Permission is hereby granted, free of charge, to any person obtaining a copy
 * of this software and associated documentation files (the "Software"), to deal
 * in the Software without restriction, including without limitation the rights
 * to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
 * copies of the Software, and to permit persons to whom the Software is
 * furnished to do so, subject to the following conditions:
 *
 * The above copyright notice and this permission notice shall be included in all
 * copies or substantial portions of the Software.
 *
 * THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
 * IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
 * FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
 * AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
 * LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
 * OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
 * SOFTWARE.
 */
export const paths = {
  prediction: 'M4 20l10 -10m0 -5v5h5m-9 -1v5h5m-9 -1v5h5m-5 -5l4 -4l4 -4 M19 10c.638 -.636 1 -1.515 1 -2.486a3.515 3.515 0 0 0 -3.517 -3.514c-.97 0 -1.847 .367 -2.483 1m-3 13l4 -4l4 -4',
  model: 'M21 16.008v-8.018a1.98 1.98 0 0 0 -1 -1.717l-7 -4.008a2.016 2.016 0 0 0 -2 0l-7 4.008c-.619 .355 -1 1.01 -1 1.718v8.018c0 .709 .381 1.363 1 1.717l7 4.008a2.016 2.016 0 0 0 2 0l7 -4.008c.619 -.355 1 -1.01 1 -1.718 M12 22v-10 M12 12l8.73 -5.04 M3.27 6.96l8.73 5.04',
  input: 'M2 8a2 2 0 0 1 2 -2h16a2 2 0 0 1 2 2v8a2 2 0 0 1 -2 2h-16a2 2 0 0 1 -2 -2l0 -8 M6 10l0 .01 M10 10l0 .01 M14 10l0 .01 M18 10l0 .01 M6 14l0 .01 M18 14l0 .01 M10 14l4 .01',
  learning: 'M39 145Q36 150 39 155L86 236Q90 244 99 244Q104 244 108 241Q112 238 114 233L168 61Q172 51 181 44Q190 37 200 37Q210 37 218 42Q226 47 230 55L277 136Q281 142 281 150Q281 158 277 164L229 248Q225 255 218.5 259Q212 263 204 262L159 262Q156 262 153 259.5Q150 257 150 253Q150 249 153 246.5Q156 244 159 244L204 244Q210 244 212 239L261 155Q264 150 261 145L214 64Q210 56 201 56Q196 56 192 59Q188 62 186 67L132 239Q128 249 119 255.5Q110 262 100 262Q90 262 82 257.5Q74 253 70 245L23 164Q19 158 19 150Q19 142 23 136L71 52Q75 45 81.5 41Q88 37 96 37L141 37Q145 37 147.5 40Q150 43 150 47Q150 51 147.5 53.5Q145 56 141 56L96 56Q90 56 88 61Z',
  trace: 'M3 12h4l3 8l4 -16l3 8h4',
  refresh: 'M4.05 11a8 8 0 1 1 .5 4m-.5 5v-5h5',
  privacy: 'M12 3l8 3v6c0 4 -3 7 -8 9c-5 -2 -8 -5 -8 -9v-6z M9 12l2 2l4 -4',
  settings: 'M4 6h4m4 0h8 M4 12h10m4 0h2 M4 18h2m4 0h10 M8 6a2 2 0 1 0 4 0a2 2 0 1 0 -4 0 M14 12a2 2 0 1 0 4 0a2 2 0 1 0 -4 0 M6 18a2 2 0 1 0 4 0a2 2 0 1 0 -4 0',
  back: 'M15 6l-6 6l6 6',
}

export function panelIcon(name: keyof typeof paths): SVGSVGElement {
  const ns = 'http://www.w3.org/2000/svg'
  const svg = document.createElementNS(ns, 'svg')
  const path = document.createElementNS(ns, 'path')
  const filled = name === 'learning'
  svg.setAttribute('aria-hidden', 'true')
  svg.setAttribute('viewBox', filled ? '0 0 300 300' : '0 0 24 24')
  svg.setAttribute('fill', filled ? 'currentColor' : 'none')
  if (!filled) {
    svg.setAttribute('stroke', 'currentColor')
    svg.setAttribute('stroke-width', '2')
    svg.setAttribute('stroke-linecap', 'round')
    svg.setAttribute('stroke-linejoin', 'round')
  }
  path.setAttribute('d', paths[name])
  svg.appendChild(path)
  return svg
}
