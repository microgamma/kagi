//! Keccak-256 as Ethereum uses it: the original Keccak padding (0x01), not
//! the SHA3-256 one (0x06).

/// Round constants, from the LFSR of the Keccak reference.
const RC: [u64; 24] = {
    let mut rc = [0u64; 24];
    let mut lfsr: u8 = 1;
    let mut round = 0;
    while round < 24 {
        let mut j = 0;
        while j < 7 {
            if lfsr & 1 != 0 {
                rc[round] ^= 1 << ((1 << j) - 1);
            }
            lfsr = if lfsr & 0x80 != 0 { (lfsr << 1) ^ 0x71 } else { lfsr << 1 };
            j += 1;
        }
        round += 1;
    }
    rc
};

/// The ρ and π steps walk the lanes in this order, with these rotations.
const PI: [usize; 24] = PI_RHO.0;
const RHO: [u32; 24] = PI_RHO.1;
const PI_RHO: ([usize; 24], [u32; 24]) = {
    let mut pi = [0usize; 24];
    let mut rho = [0u32; 24];
    let (mut x, mut y) = (1usize, 0usize);
    let mut t = 0;
    while t < 24 {
        let nx = y;
        let ny = (2 * x + 3 * y) % 5;
        x = nx;
        y = ny;
        pi[t] = x + 5 * y;
        rho[t] = (((t + 1) * (t + 2) / 2) % 64) as u32;
        t += 1;
    }
    (pi, rho)
};

fn keccak_f(a: &mut [u64; 25]) {
    for rc in RC {
        // θ
        let mut c = [0u64; 5];
        for x in 0..5 {
            c[x] = a[x] ^ a[x + 5] ^ a[x + 10] ^ a[x + 15] ^ a[x + 20];
        }
        for x in 0..5 {
            let d = c[(x + 4) % 5] ^ c[(x + 1) % 5].rotate_left(1);
            for y in 0..5 {
                a[x + 5 * y] ^= d;
            }
        }
        // ρ and π
        let mut current = a[1];
        for t in 0..24 {
            let next = a[PI[t]];
            a[PI[t]] = current.rotate_left(RHO[t]);
            current = next;
        }
        // χ
        for y in 0..5 {
            let row = [a[5 * y], a[5 * y + 1], a[5 * y + 2], a[5 * y + 3], a[5 * y + 4]];
            for x in 0..5 {
                a[5 * y + x] = row[x] ^ (!row[(x + 1) % 5] & row[(x + 2) % 5]);
            }
        }
        // ι
        a[0] ^= rc;
    }
}

const RATE: usize = 136;

/// Streaming Keccak-256.
#[derive(Clone)]
pub struct Keccak256 {
    state: [u64; 25],
    buf: [u8; RATE],
    len: usize,
}

impl Default for Keccak256 {
    fn default() -> Self {
        Self::new()
    }
}

impl Keccak256 {
    pub const fn new() -> Self {
        Self { state: [0; 25], buf: [0; RATE], len: 0 }
    }

    pub fn digest(data: &[u8]) -> [u8; 32] {
        let mut k = Self::new();
        k.update(data);
        k.finalize()
    }

    pub fn update(&mut self, mut data: &[u8]) {
        while !data.is_empty() {
            let n = (RATE - self.len).min(data.len());
            self.buf[self.len..self.len + n].copy_from_slice(&data[..n]);
            self.len += n;
            data = &data[n..];
            if self.len == RATE {
                self.absorb();
            }
        }
    }

    fn absorb(&mut self) {
        for (lane, chunk) in self.state.iter_mut().zip(self.buf.chunks_exact(8)) {
            let mut b = [0u8; 8];
            b.copy_from_slice(chunk);
            *lane ^= u64::from_le_bytes(b);
        }
        keccak_f(&mut self.state);
        self.len = 0;
    }

    pub fn finalize(mut self) -> [u8; 32] {
        self.buf[self.len..].fill(0);
        self.buf[self.len] ^= 0x01;
        self.buf[RATE - 1] ^= 0x80;
        self.absorb();
        let mut out = [0u8; 32];
        for (chunk, lane) in out.chunks_exact_mut(8).zip(self.state) {
            chunk.copy_from_slice(&lane.to_le_bytes());
        }
        out
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::hex::tests::h;

    #[test]
    fn round_constants() {
        assert_eq!(RC[0], 1);
        assert_eq!(RC[1], 0x8082);
        assert_eq!(RC[23], 0x8000_0000_8000_8008);
    }

    #[test]
    fn vectors() {
        assert_eq!(
            Keccak256::digest(b"").to_vec(),
            h("c5d2460186f7233c927e7db2dcc703c0e500b653ca82273b7bfad8045d85a470")
        );
        assert_eq!(
            Keccak256::digest(b"abc").to_vec(),
            h("4e03657aea45a94fc7d47ba826c8d667c0d1e6e33a64a036ec44f58fa12d6c45")
        );
        // Exactly one rate block, so padding takes a block of its own.
        let block = [0x61u8; RATE];
        let mut k = Keccak256::new();
        k.update(&block[..100]);
        k.update(&block[100..]);
        assert_eq!(k.finalize(), Keccak256::digest(&block));
    }
}
