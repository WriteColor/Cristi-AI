use std::io::{self, Read, Write};
use std::sync::{Arc, Mutex};

pub const MAGIC_BYTE_1: u8 = 0xAA;
pub const MAGIC_BYTE_2: u8 = 0x55;

// Outbound packet types (Rust -> Node.js)
pub const OUT_MIC_CHUNK: u8 = 0x01;
pub const OUT_VIDEO_FRAME: u8 = 0x02;
pub const OUT_STATUS: u8 = 0x03;
pub const OUT_MIC_VAD: u8 = 0x04;

// Inbound packet types (Node.js -> Rust)
pub const IN_AUDIO_CHUNK: u8 = 0x01;
pub const IN_FLUSH_PLAYBACK: u8 = 0x02;
pub const IN_SET_MUTE: u8 = 0x03;
pub const IN_CAPTURE_SCREEN: u8 = 0x04;
pub const IN_SET_VIDEO_SOURCE: u8 = 0x05;
pub const IN_DRAW_GUIDE: u8 = 0x06;
pub const IN_CLEAR_GUIDE: u8 = 0x07;
pub const IN_PING: u8 = 0x08;
pub const IN_SET_AUDIO_CONFIG: u8 = 0x09;

#[derive(Clone)]
pub struct StdoutWriter {
    inner: Arc<Mutex<io::Stdout>>,
}

impl StdoutWriter {
    pub fn new() -> Self {
        Self {
            inner: Arc::new(Mutex::new(io::stdout())),
        }
    }

    pub fn send_packet(&self, pkt_type: u8, payload: &[u8]) {
        let len = payload.len() as u32;
        let mut header = [0u8; 7];
        header[0] = MAGIC_BYTE_1;
        header[1] = MAGIC_BYTE_2;
        header[2] = pkt_type;
        header[3..7].copy_from_slice(&len.to_le_bytes());

        if let Ok(mut out) = self.inner.lock() {
            let _ = out.write_all(&header);
            if !payload.is_empty() {
                let _ = out.write_all(payload);
            }
            let _ = out.flush();
        }
    }

    pub fn send_status(&self, status: &str) {
        self.send_packet(OUT_STATUS, status.as_bytes());
    }
}

pub struct InboundPacket {
    pub pkt_type: u8,
    pub payload: Vec<u8>,
}

pub fn read_next_packet<R: Read>(reader: &mut R) -> io::Result<Option<InboundPacket>> {
    let mut b = [0u8; 1];
    // Resynchronize on Magic Bytes [0xAA, 0x55]
    loop {
        match reader.read_exact(&mut b) {
            Ok(_) => {
                if b[0] == MAGIC_BYTE_1 {
                    match reader.read_exact(&mut b) {
                        Ok(_) => {
                            if b[0] == MAGIC_BYTE_2 {
                                break;
                            }
                        }
                        Err(e) if e.kind() == io::ErrorKind::UnexpectedEof => return Ok(None),
                        Err(e) => return Err(e),
                    }
                }
            }
            Err(e) if e.kind() == io::ErrorKind::UnexpectedEof => return Ok(None),
            Err(e) => return Err(e),
        }
    }

    let mut meta = [0u8; 5];
    reader.read_exact(&mut meta)?;
    let pkt_type = meta[0];
    let len = u32::from_le_bytes([meta[1], meta[2], meta[3], meta[4]]) as usize;

    if len > 16 * 1024 * 1024 {
        return Err(io::Error::new(
            io::ErrorKind::InvalidData,
            format!("Payload too large: {}", len),
        ));
    }

    let mut payload = vec![0u8; len];
    if len > 0 {
        reader.read_exact(&mut payload)?;
    }

    Ok(Some(InboundPacket { pkt_type, payload }))
}
