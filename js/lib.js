// ------------------------------------------------------------------------------------- //
// Globals
// ------------------------------------------------------------------------------------- //
import roots from './roots.js';

function $id(element) { return document.getElementById(element) }

const RED = "#FF0629";
const BLACK = "#220629";
const WHITE = "#F4EBF4"

const WASM_PAGE_SIZE = 1024 * 64;
const PAGES = 64;  // Enough for 1024x1024 image
const PALETTE_PAGES = 2;
const MAX_ITERS = 500;

const prompt = "Click on the right image (or press Spacebar) to pick your guess";
let resizeThrottle = false;

let guess = [0.0, 0.0];
let guessCounter = 0;
let points = 0;
let madeGuess = false;
let madeTentativeGuess = false;
let bestScore = parseInt(localStorage.getItem("bestScore")) || 0;
let maxGuesses = parseInt(localStorage.getItem("maxGuesses")) || 0;

const clueCanvasContainer = $id("clueCanvasContainer");
const guessCanvasContainer = $id("guessCanvasContainer");
const titleContainer = $id("titleContainer")
const clueCanvas = $id("clueCanvas")
const guessCanvas = $id("guessCanvas")
const guessSpan = $id("guessCounter");
const pointsSpan = $id("points");
const bestSpan = $id("bestScore");
const maxSpan = $id("maxGuesses");
const yesButton = $id("yesButton");
const noButton = $id("noButton");

bestSpan.innerHTML = Number.parseInt(bestScore);
maxSpan.innerHTML = Number.parseInt(maxGuesses);

const pointsAddedSpan = $id("pointsAdded");
const promptSpan = $id("promptSpan");
const periodSelect = $id("periodSelect");
const randomOrderCheck = $id("randomOrderCheck");

let currentClueIndices = {};
for (let [period, rootList] of Object.entries(roots)) {
    currentClueIndices[period] = rootList.length;
}
let clue = newClue(periodSelect.value);

// ------------------------------------------------------------------------------------- //
// Views
// ------------------------------------------------------------------------------------- //

class View {
    // View parameters
    center;
    PPU;
    initCenter;
    initPPU;
    initDiameter;
    xlims;
    ylims;
    isClue;

    // Canvas variables
    canvas;
    ctx;
    img;

    // Buffer canvas
    bufferCanvas;
    bufferCtx;

    // Pointer coordinates
    pointerCanvas;
    pointerOn;
    scale;
    isZooming;

    // Drag coordinates
    dragged;
    dragStartCanvas;
    translationComplex;

    // WASM functions and memory
    wasmMem;
    wasmMem8;
    wasmShared;
    wasmObj;

    constructor(canvas, center, diameter, isClue) {
        this.center = [...center];
        this.initCenter = [...center];
        this.initDiameter = diameter;

        const maxRadius = diameter / 2;
        this.xlims = [this.initCenter[0] - maxRadius, this.initCenter[0] + maxRadius];
        this.ylims = [this.initCenter[1] - maxRadius, this.initCenter[1] + maxRadius];

        this.canvas = canvas;
        this.PPU = Math.min(canvas.width, canvas.height) / diameter;
        this.initPPU = this.PPU;
        this.ctx = canvas.getContext("2d");

        this.isClue = isClue;

        this.scale = 1;
        this.isZooming = false;

        this.bufferCanvas = document.createElement("canvas");
        this.bufferCanvas.width = canvas.width;
        this.bufferCanvas.height = canvas.height;
        this.bufferCtx = this.bufferCanvas.getContext("2d");
        this.img = this.bufferCtx.createImageData(canvas.width, canvas.height);

        this.wasmMem = new WebAssembly.Memory({ initial: PAGES + PALETTE_PAGES });
        this.wasmMem8 = new Uint8ClampedArray(this.wasmMem.buffer);
        this.wasmShared = {
            math: { log2: Math.log2 },
            js: {
                shared_mem: this.wasmMem,
                image_offset: 0,
                palette_offset: WASM_PAGE_SIZE * PAGES
            },
        }

        this.dragged = false;
        this.pointerOn = false;

        this.canvas.addEventListener("mousemove", this.mouseTrack(this), false);
        this.canvas.addEventListener("mousedown", this.dragHandler(this), false);
        this.canvas.addEventListener("mouseover", this.mouseOver(this, true), false);
        this.canvas.addEventListener("mouseout", this.mouseOver(this, false), false);
        this.canvas.addEventListener("wheel", this.wheelZoom(this), false);
    }

    async initialize() {
        this.wasmObj = await WebAssembly.instantiateStreaming(
            fetch("./wat/plot.wasm"),
            this.wasmShared
        );
        this.wasmObj.instance.exports.gen_palette();
        this.resize(true);
    }

    reset(center, diameter) {
        this.center = [...center];
        this.initCenter = [...center];
        this.initDiameter = diameter;
        this.PPU = Math.min(this.canvas.width, this.canvas.height) / diameter;
        this.initPPU = this.PPU;

        let maxRadius = diameter / 2;
        this.xlims = [this.initCenter[0] - maxRadius, this.initCenter[0] + maxRadius];
        this.ylims = [this.initCenter[1] - maxRadius, this.initCenter[1] + maxRadius];
    }

    // Plotting functions

    resize(isFirstTime = false) {
        const canvasContainer = this.isClue ? clueCanvasContainer : guessCanvasContainer;

        this.canvas.width = canvasContainer.clientWidth;
        this.canvas.height = canvasContainer.clientHeight;

        this.bufferCanvas.width = this.canvas.width;
        this.bufferCanvas.height = this.canvas.height;
        this.img = this.bufferCtx.createImageData(this.canvas.width, this.canvas.height);

        if (isFirstTime) {
            this.PPU = Math.min(this.canvas.width, this.canvas.height) / this.initDiameter;
            this.initPPU = this.PPU;
        }
        this.update();
    }

    update(bounded = true) {
        if (bounded) this.moveToBounds();

        this.wasmObj.instance.exports.mandel_plot(
            this.canvas.width, this.canvas.height, this.center[0], this.center[1], this.PPU, MAX_ITERS
        );
        this.img.data.set(this.wasmMem8.slice(0, this.img.data.length));
        this.redraw();
    }

    moveToBounds() {
        const currentRadius = Math.min(this.canvas.width, this.canvas.height) / (2 * this.PPU);

        if (currentRadius * 2 > this.initDiameter) {
            this.center = [...this.initCenter];
            this.PPU = Math.min(this.canvas.width, this.canvas.height) / this.initDiameter;
            return;
        }

        const xLow = this.xlims[0] + currentRadius;
        const xHigh = this.xlims[1] - currentRadius;
        const yLow = this.ylims[0] + currentRadius;
        const yHigh = this.ylims[1] - currentRadius;

        this.center[0] = Math.max(xLow, Math.min(xHigh, this.center[0]));
        this.center[1] = Math.max(yLow, Math.min(yHigh, this.center[1]));
    }

    redraw(corner = [0, 0]) {
        this.bufferCtx.putImageData(this.img, 0, 0);
        const guessCanvasCoord = this.complexToCanvas(guess);

        if (madeTentativeGuess) {
            const innerCircle = new Path2D();
            const borderCircle = new Path2D();

            borderCircle.arc(guessCanvasCoord[0], guessCanvasCoord[1], 7, 0, 2 * Math.PI);
            this.bufferCtx.fillStyle = "white";
            this.bufferCtx.fill(borderCircle);

            innerCircle.arc(guessCanvasCoord[0], guessCanvasCoord[1], 5, 0, 2 * Math.PI);
            this.bufferCtx.fillStyle = RED;
            this.bufferCtx.fill(innerCircle);
        }

        if (madeGuess) {
            const guessInnerCircle = new Path2D();
            const guessBorderCircle = new Path2D();
            guessInnerCircle.arc(guessCanvasCoord[0], guessCanvasCoord[1], 5, 0, 2 * Math.PI);
            guessBorderCircle.arc(guessCanvasCoord[0], guessCanvasCoord[1], 7, 0, 2 * Math.PI);

            const clueInnerCircle = new Path2D();
            const clueBorderCircle = new Path2D();
            const clueCanvasCoord = this.complexToCanvas(clue.z);
            clueInnerCircle.arc(clueCanvasCoord[0], clueCanvasCoord[1], 5, 0, 2 * Math.PI);
            clueBorderCircle.arc(clueCanvasCoord[0], clueCanvasCoord[1], 7, 0, 2 * Math.PI);

            this.bufferCtx.fillStyle = "white";
            this.bufferCtx.fill(guessBorderCircle);
            this.bufferCtx.fill(clueBorderCircle);

            this.bufferCtx.fillStyle = RED;
            this.bufferCtx.fill(guessInnerCircle);
            this.bufferCtx.fill(clueInnerCircle);

            this.bufferCtx.strokeStyle = RED;
            this.bufferCtx.beginPath();
            this.bufferCtx.moveTo(clueCanvasCoord[0], clueCanvasCoord[1]);
            this.bufferCtx.lineTo(guessCanvasCoord[0], guessCanvasCoord[1]);
            this.bufferCtx.stroke();
        }

        this.ctx.clearRect(0, 0, this.canvas.width, this.canvas.height);
        this.ctx.drawImage(this.bufferCanvas, corner[0], corner[1]);
    }

    // Coordinate changes

    canvasToComplex(point) {
        const real = this.center[0] + (point[0] - this.canvas.width / 2) / this.PPU;
        const imag = this.center[1] - (point[1] - this.canvas.height / 2) / this.PPU;
        return [real, imag];
    }

    complexToCanvas(z) {
        const x = this.canvas.width / 2 + this.PPU * (z[0] - this.center[0]);
        const y = this.canvas.height / 2 - this.PPU * (z[1] - this.center[1]);
        return [x, y];
    }

    // Event handlers

    mouseTrack(view) {
        return (event) => {
            view.pointerCanvas = eventClampedPos(event);
            let pointerComplex = view.canvasToComplex(view.pointerCanvas);

            if (!view.isClue) {
                $id("pointerX").innerHTML = Number.parseFloat(
                    pointerComplex[0]
                ).toFixed(14);
                $id("pointerY").innerHTML = Number.parseFloat(
                    pointerComplex[1]
                ).toFixed(14);
            }

            if (view.dragStartCanvas) {
                view.dragged = true;
                let dragStartComplex = view.canvasToComplex(view.dragStartCanvas);

                let translationCanvas = subVector(
                    view.pointerCanvas,
                    view.dragStartCanvas
                );

                view.translationComplex = subVector(
                    dragStartComplex,
                    pointerComplex
                );

                view.redraw(translationCanvas);
            };
        };
    }

    dragHandler(view) {
        return (event) => {
            if (event.button == 0) {
                view.dragStartCanvas = eventClampedPos(event);
                view.dragged = false;
            };
        };
    }

    mouseOver(view, isOver) {
        return (event) => { view.pointerOn = isOver; }
    }

    wheelZoom(view) {
        return (event) => {
            event.preventDefault();
            if (view.pointerCanvas) {
                let pointerComplex = view.canvasToComplex(view.pointerCanvas);

                view.scale += event.deltaY * -0.01;
                view.scale = Math.min(Math.max(0.02, view.scale), 50);
                view.scale = Math.max(view.initPPU / view.PPU, view.scale)

                view.ctx.clearRect(0, 0, this.canvas.width, this.canvas.height);
                view.ctx.translate(view.pointerCanvas[0], view.pointerCanvas[1]);
                view.ctx.scale(view.scale, view.scale);
                view.ctx.translate(-view.pointerCanvas[0], -view.pointerCanvas[1]);
                view.redraw();

                view.ctx.setTransform(1, 0, 0, 1, 0, 0);
                window.clearTimeout(view.isZooming);

                view.isZooming = setTimeout(() => {
                    view.PPU *= view.scale;
                    view.center = addVector(
                        multVector(1 / view.scale, view.center),
                        multVector(1 - 1 / view.scale, pointerComplex)
                    );
                    view.update();
                    view.scale = 1;
                }, 100);
            }
        };
    }
}

const clueView = new View(clueCanvas, clue.z, clue.diam, true);
const guessView = new View(guessCanvas, [-0.5, 0.0], 4.0, false);

clueView.initialize();
guessView.initialize();
guessCanvas.focus({ focusVisible: false });

document.addEventListener("mouseup", dragHandler, false);
document.addEventListener("keydown", keyHandler, false);
window.addEventListener("resize", debounce(resizeCanvases, 250), false);

// ------------------------------------------------------------------------------------- //
// Event Listeners
// ------------------------------------------------------------------------------------- //

const offsetToClampedPos = (offset, dim, offsetDim) => {
    let pos = offset - (offsetDim - dim) / 2;
    return pos < 0 ? 0 : pos > dim ? dim : pos;
};

const eventClampedPos = (event) => {
    const x = offsetToClampedPos(
        event.offsetX,
        event.target.width,
        event.target.offsetWidth
    );
    const y = offsetToClampedPos(
        event.offsetY,
        event.target.height,
        event.target.offsetHeight
    );
    return [x, y];
};

function debounce(callback, delay) {
    let timer
    return () => {
        clearTimeout(timer)
        timer = setTimeout(() => {
            callback();
        }, delay)
    }
}

function resizeCanvases() {
    clueView.resize();
    guessView.resize();
};

function cancelGuess() {
    madeTentativeGuess = false;
    promptSpan.innerHTML = prompt;
    promptSpan.style.color = BLACK;
    yesButton.style.display = "none";
    noButton.style.display = "none";
    guessView.redraw();

    yesButton.onclick = null;
    noButton.onclick = null;
}

function makeGuess() {
    if (guessView.pointerCanvas) {
        guess = guessView.canvasToComplex(guessView.pointerCanvas);
        madeTentativeGuess = true;

        promptSpan.innerHTML = "Confirm your guess?";
        promptSpan.style.color = RED;

        yesButton.style.display = "inline";
        noButton.style.display = "inline";

        yesButton.onclick = endTurn;
        noButton.onclick = cancelGuess;

        guessView.redraw();
    }
}

function dragHandler(event) {
    if (event.button == 0) {
        const almostNoDrag = !guessView.dragged ||
            distance(guessView.dragStartCanvas, guessView.pointerCanvas) < 6;

        if (!madeGuess && guessView.pointerOn && almostNoDrag) {
            makeGuess();
        }

        for (let view of [clueView, guessView]) {
            if (view.dragged) {
                view.center = addVector(view.center, view.translationComplex);
                view.update();
            }

            view.dragStartCanvas = null;
            view.dragged = false;
        }
    }
}

function keyHandler(event) {
    if (event.key == "r") {
        event.preventDefault();
    }

    if (event.key == " ") {
        event.preventDefault();
        if (madeGuess) {
            newTurn();
            return;
        } else if (madeTentativeGuess) {
            endTurn();
            return;
        }
    }

    if (event.key == "Escape") {
        if (madeTentativeGuess) {
            event.preventDefault();
            cancelGuess();
            return;
        }
    }

    const view = guessView.pointerOn
        ? guessView
        : clueView.pointerOn
            ? clueView
            : null;
    if (!view) {
        return;
    }

    switch (event.key) {
        case "r":
            resetView(view)
            break;
        case " ":
            if (!madeGuess && guessView.pointerOn) {
                makeGuess();
            }
            break
    }
}

function resetView(view) {
    view.center = [...view.initCenter];

    view.PPU = Math.min(view.canvas.width, view.canvas.height) / view.initDiameter;
    view.initPPU = view.PPU;
    view.update(false);
}

// ------------------------------------------------------------------------------------- //
// Game related functions
// ------------------------------------------------------------------------------------- //

function getClue(periodString, index) {
    const root = roots[periodString][index];
    return { z: [root.x, root.y], diam: root.diam }
}

function newClue(periodString) {
    yesButton.style.display = "none";
    yesButton.onclick = null;
    spacebarSpan.style.display = "none";

    let period = parseInt(periodString);

    while (currentClueIndices[period] == 0 && period < 16) {
        period = period == 6 ? 8 : period == 13 ? 16 : period + 1;
        periodSelect.value = String(period);
    }
    periodString = String(period);
    currentClueIndices[periodString] -= 1

    const i = currentClueIndices[periodString];
    let j = i;

    if (randomOrderCheck.checked) {
        j = Math.floor(Math.random() * (i + 1));
        [roots[periodString][i], roots[periodString][j]] =
            [roots[periodString][j], roots[periodString][i]];
    }

    return getClue(periodString, i)
}

function addPoints(distance) {
    const maxThreshold = 2.0 - Math.log2(clue.diam);
    const r = Math.max(2.0 - Math.log2(distance), 0.0);
    const extraPoints = Math.min(Math.round(900 * r / maxThreshold + 100), 1000);
    points += extraPoints;
    return extraPoints
}


function endTurn() {
    madeTentativeGuess = false;
    madeGuess = true;

    promptSpan.innerHTML = "Try another one?";
    promptSpan.style.color = BLACK;
    yesButton.style.display = "inline";
    noButton.style.display = "none";
    spacebarSpan.style.display = "inline";

    yesButton.onclick = newTurn;
    noButton.onclick = null;

    $id('rootX').innerHTML = Number.parseFloat(clue.z[0]).toFixed(14);
    $id('rootY').innerHTML = Number.parseFloat(clue.z[1]).toFixed(14);

    const d = distance(clue.z, guess);
    pointsSpan.innerHTML = Number.parseInt(points);
    pointsAddedSpan.innerHTML = " + " + Number.parseInt(addPoints(d)) + " (of 1000)";
    if (points > bestScore) {
        bestScore = points;
        bestSpan.innerHTML = Number.parseInt(bestScore);
        bestSpan.classList.add("highlightText");
        localStorage.setItem("bestScore", String(bestScore));
    }

    guessView.PPU = Math.min(Math.min(guessView.canvas.width, guessView.canvas.height) / (2 * d), clueView.PPU);
    guessView.center = midpoint(clue.z, guess);

    guessCounter += 1;
    guessSpan.innerHTML = guessCounter;
    guessSpan.classList.add("highlightText");
    if (guessCounter > maxGuesses) {
        maxGuesses = guessCounter;
        maxSpan.innerHTML = Number.parseInt(maxGuesses);
        maxSpan.classList.add("highlightText");
        localStorage.setItem("maxGuesses", String(maxGuesses));
    }

    resetView(clueView);
    guessView.update(false);
}

function newTurn(render = true) {
    madeGuess = false;

    $id('rootX').innerHTML = "?.????????????????";
    $id('rootY').innerHTML = "?.????????????????";

    pointsSpan.innerHTML = Number.parseInt(points);
    pointsAddedSpan.innerHTML = "";
    promptSpan.innerHTML = prompt;

    promptSpan.classList.remove("highlightText");
    guessSpan.classList.remove("highlightText");
    maxSpan.classList.remove("highlightText");
    bestSpan.classList.remove("highlightText");

    clue = newClue(periodSelect.value);

    guessView.center = guessView.initCenter;
    guessView.PPU = guessView.initPPU;

    clueView.reset(clue.z, clue.diam);

    if (render) {
        guessView.update(false);
        clueView.update(false);
    }
}

// ------------------------------------------------------------------------------------- //
// Vector Operations
// ------------------------------------------------------------------------------------- //

function addVector(v1, v2) {
    return v1.map((e, i) => e + v2[i])
}

function subVector(v1, v2) {
    return v1.map((e, i) => e - v2[i])
}

function multVector(c, v) {
    return v.map((e, i) => c * e)
}

function distance(v1, v2) {
    return Math.sqrt((v1[0] - v2[0]) ** 2 + (v1[1] - v2[1]) ** 2)
}

function midpoint(v1, v2) {
    return multVector(0.5, addVector(v1, v2))
}

// ------------------------------------------------------------------------------------- //
// Menu Functions
// ------------------------------------------------------------------------------------- //

const menu = document.querySelector(".menu");
const menuItems = document.querySelectorAll(".menuItem");
const hamburger = document.querySelector(".hamburger");
const closeIcon = document.querySelector(".closeIcon");
const menuIcon = document.querySelector(".menuIcon");
const collapsibleMenus = document.querySelectorAll(".collapsibleMenu");

function toggleMenu() {
    if (menu.classList.contains("showMenu")) {
        menu.classList.remove("showMenu");
        closeIcon.style.display = "none";
        menuIcon.style.display = "block";
    } else {
        menu.classList.add("showMenu");
        closeIcon.style.display = "block";
        menuIcon.style.display = "none";
    }
}

hamburger.addEventListener("click", toggleMenu);