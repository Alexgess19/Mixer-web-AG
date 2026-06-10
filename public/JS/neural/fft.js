// ======================================
// FFT
// ======================================
export class FFT {

    constructor(size) {

        this.size = size;

        this.cos = new Float32Array(size / 2);
        this.sin = new Float32Array(size / 2);

        for (let i = 0; i < size / 2; i++) {

            this.cos[i] =
                Math.cos(
                    -2 * Math.PI * i / size
                );

            this.sin[i] =
                Math.sin(
                    -2 * Math.PI * i / size
                );
        }
    }

    reverseBits(x, bits) {

        let y = 0;

        for (let i = 0; i < bits; i++) {

            y <<= 1;
            y |= x & 1;
            x >>= 1;
        }

        return y;
    }

    transform(input) {

        const N = this.size;

        const bits =
            Math.log2(N);

        const real =
            new Float32Array(N);

        const imag =
            new Float32Array(N);

        for (let i = 0; i < N; i++) {

            const j =
                this.reverseBits(
                    i,
                    bits
                );

            real[j] =
                input[i];
        }

        for (
            let len = 2;
            len <= N;
            len <<= 1
        ) {

            const half =
                len >> 1;

            const step =
                N / len;

            for (
                let i = 0;
                i < N;
                i += len
            ) {

                for (
                    let j = 0;
                    j < half;
                    j++
                ) {

                    const k =
                        j * step;

                    const cos =
                        this.cos[k];

                    const sin =
                        this.sin[k];

                    const tr =
                        real[i + j + half]
                        * cos
                        -
                        imag[i + j + half]
                        * sin;

                    const ti =
                        real[i + j + half]
                        * sin
                        +
                        imag[i + j + half]
                        * cos;

                    real[i + j + half] =
                        real[i + j]
                        - tr;

                    imag[i + j + half] =
                        imag[i + j]
                        - ti;

                    real[i + j] += tr;
                    imag[i + j] += ti;
                }
            }
        }

        return {

            real,
            imag

        };
    }

    magnitude(result) {

        const bins =
            this.size / 2;

        const output =
            new Float32Array(
                bins
            );

        for (
            let i = 0;
            i < bins;
            i++
        ) {

            output[i] =
                Math.sqrt(
                    result.real[i] *
                    result.real[i]
                    +
                    result.imag[i] *
                    result.imag[i]
                );
        }

        return output;
    }
}