//! WAV encoding (PCM16 mono, hand-rolled 44-byte header — no crate) and
//! linear resampling, ported from open-skydive's `audio/sources.py`
//! `resample` / `pcm_to_wav` (MIT). Linear interpolation is "good enough
//! for speech", which is all the STT services need.

/// Clamp a float sample to PCM16.
pub fn f32_to_pcm16(x: f32) -> i16 {
    let v = (x.clamp(-1.0, 1.0) * 32767.0).round();
    v as i16
}

/// Linear resampling of mono samples. Identity when rates match.
pub fn resample_linear(input: &[f32], src_rate: u32, dst_rate: u32) -> Vec<f32> {
    if src_rate == dst_rate || input.is_empty() {
        return input.to_vec();
    }
    let n = (input.len() as f64 * dst_rate as f64 / src_rate as f64) as usize;
    let mut out = vec![0.0f32; n];
    for (i, slot) in out.iter_mut().enumerate() {
        let pos = i as f64 * src_rate as f64 / dst_rate as f64;
        let j = pos as usize;
        let frac = (pos - j as f64) as f32;
        let a = input.get(j).copied().unwrap_or(0.0);
        let b = input.get(j + 1).copied().unwrap_or(a);
        *slot = a + (b - a) * frac;
    }
    out
}

/// Encode mono PCM16 samples as a WAV file (44-byte canonical header).
pub fn encode_wav_pcm16(samples: &[i16], rate: u32) -> Vec<u8> {
    let data_len = (samples.len() * 2) as u32;
    let mut out = Vec::with_capacity(44 + data_len as usize);
    out.extend_from_slice(b"RIFF");
    out.extend_from_slice(&(36 + data_len).to_le_bytes());
    out.extend_from_slice(b"WAVE");
    out.extend_from_slice(b"fmt ");
    out.extend_from_slice(&16u32.to_le_bytes()); // fmt chunk size
    out.extend_from_slice(&1u16.to_le_bytes()); // PCM
    out.extend_from_slice(&1u16.to_le_bytes()); // mono
    out.extend_from_slice(&rate.to_le_bytes());
    out.extend_from_slice(&(rate * 2).to_le_bytes()); // byte rate
    out.extend_from_slice(&2u16.to_le_bytes()); // block align
    out.extend_from_slice(&16u16.to_le_bytes()); // bits per sample
    out.extend_from_slice(b"data");
    out.extend_from_slice(&data_len.to_le_bytes());
    for s in samples {
        out.extend_from_slice(&s.to_le_bytes());
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn wav_header_describes_the_payload() {
        let wav = encode_wav_pcm16(&[0, 1000, -1000], 16000);
        assert_eq!(&wav[0..4], b"RIFF");
        assert_eq!(&wav[8..12], b"WAVE");
        assert_eq!(u32::from_le_bytes(wav[4..8].try_into().unwrap()), 36 + 6);
        assert_eq!(u32::from_le_bytes(wav[24..28].try_into().unwrap()), 16000);
        assert_eq!(u32::from_le_bytes(wav[40..44].try_into().unwrap()), 6);
        assert_eq!(wav.len(), 50);
        // Samples start at byte 44: [0, 1000, -1000] at 44..46, 46..48, 48..50.
        assert_eq!(i16::from_le_bytes(wav[46..48].try_into().unwrap()), 1000);
        assert_eq!(i16::from_le_bytes(wav[48..50].try_into().unwrap()), -1000);
    }

    #[test]
    fn resample_identity_and_downsample() {
        let input: Vec<f32> = (0..480).map(|i| i as f32 / 480.0).collect();
        assert_eq!(resample_linear(&input, 16000, 16000), input);
        let down = resample_linear(&input, 48000, 16000);
        assert_eq!(down.len(), 160);
        assert!((down[0] - input[0]).abs() < 1e-6);
        // Downsampled point 1 comes from input ~3: value 3/480.
        assert!((down[1] - 3.0 / 480.0).abs() < 0.01);
    }

    #[test]
    fn f32_clamps_to_pcm16() {
        assert_eq!(f32_to_pcm16(0.5), 16384);
        assert_eq!(f32_to_pcm16(2.0), 32767);
        assert_eq!(f32_to_pcm16(-2.0), -32767);
    }
}
