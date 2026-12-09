use md5::{Digest, Md5};
use std::fmt::Write;

pub const MAX_BYTES: usize = 30 * 1024 * 1024;
const MAX_WORD_BYTES: usize = 256;
const MAX_AFFIXES: usize = 32;
const FORMAT: &str = "format";

fn number(data: &[u8], at: usize, bytes: usize) -> Option<usize> {
    let range = data.get(at..at.checked_add(bytes)?)?;
    match *range {
        [byte] => Some(usize::from(byte)),
        [a, b] => Some(usize::from(u16::from_le_bytes([a, b]))),
        [a, b, c, d] => usize::try_from(u32::from_le_bytes([a, b, c, d])).ok(),
        _ => None,
    }
}

fn table(data: &[u8]) -> Option<Vec<&str>> {
    let text = std::str::from_utf8(data.strip_suffix(&[0])?).ok()?;
    let lines = text
        .trim_end_matches('\0')
        .split_terminator('\0')
        .collect::<Vec<_>>();
    lines
        .iter()
        .all(|line| !line.is_empty() && !line.contains(['\r', '\n']))
        .then_some(lines)
}

struct Dictionary<'a> {
    file: &'a [u8],
    visited: Vec<u8>,
    prefix: Vec<u8>,
    entries: String,
    count: usize,
    aliases: usize,
}

impl Dictionary<'_> {
    fn entry(&mut self, suffix: &[u8], alias: usize) -> Option<()> {
        if alias > self.aliases
            || self.prefix.len() + suffix.len() > MAX_WORD_BYTES
            || self.entries.len() > MAX_BYTES * 8
        {
            return None;
        }
        let word = [self.prefix.as_slice(), suffix].concat();
        let word = std::str::from_utf8(&word).ok()?;
        if word.is_empty() || word.contains(['\r', '\n', '\t']) {
            return None;
        }
        if word.contains('/') {
            self.entries.push_str(&word.replace('/', r"\/"));
        } else {
            self.entries.push_str(word);
        }
        if alias != 0 {
            write!(self.entries, "/{alias}").ok()?;
        }
        self.entries.push('\n');
        self.count += 1;
        Some(())
    }

    fn leaf(&mut self, id: u8, at: usize) -> Option<()> {
        let alias = (usize::from(id & 0x1f) << 8) + usize::from(*self.file.get(at + 1)?);
        let mut tail = at + 2;
        let suffix = if id & 0x40 != 0 {
            let end = self
                .file
                .get(tail..)?
                .iter()
                .take(MAX_WORD_BYTES + 1)
                .position(|byte| *byte == 0)?;
            let value = &self.file[tail..tail + end];
            tail += end + 1;
            value
        } else {
            &[]
        };
        if alias != 0x1fff {
            self.entry(suffix, alias)?;
        } else if id & 0x20 == 0 {
            return None;
        }
        if id & 0x20 == 0 {
            return Some(());
        }
        for index in 0..=MAX_AFFIXES {
            let other = number(self.file, tail + index * 2, 2)?;
            if other == 0xffff {
                return Some(());
            }
            self.entry(suffix, other)?;
        }
        None
    }

    fn visit_child(&mut self, at: usize, after_table: usize, char_byte: u8) -> Option<()> {
        if at < after_table || self.prefix.len() >= MAX_WORD_BYTES {
            return None;
        }
        if char_byte == 0 && *self.file.get(at)? & 0x80 != 0 {
            return None;
        }
        if char_byte != 0 {
            self.prefix.push(char_byte);
        }
        self.visit(at)?;
        if char_byte != 0 {
            self.prefix.pop();
        }
        Some(())
    }

    fn list(&mut self, id: u8, at: usize) -> Option<()> {
        let count = usize::from(id & 0x0f);
        if count == 0 {
            return None;
        }
        let width = if id & 0x10 != 0 { 2 } else { 1 };
        let end = at + 1 + count * (1 + width);
        for i in 0..count {
            let offset = at + 1 + i * (1 + width);
            let letter = *self.file.get(offset)?;
            let child = end.checked_add(number(self.file, offset + 1, width)?)?;
            self.visit_child(child, end, letter)?;
        }
        Some(())
    }

    fn lookup(&mut self, id: u8, at: usize) -> Option<()> {
        let first = usize::from(*self.file.get(at + 1)?);
        let count = usize::from(*self.file.get(at + 2)?);
        if first + count > 256 {
            return None;
        }
        let zero = usize::from(id & 1);
        let width = if id & 2 != 0 { 4 } else { 2 };
        let end = at + 3 + (zero + count) * width;
        for i in 0..(zero + count) {
            let relative = number(self.file, at + 3 + i * width, width)?;
            if relative == 0 {
                continue;
            }
            let letter = if i < zero {
                0
            } else {
                (first + i - zero) as u8
            };
            let child = if width == 4 { relative } else { at + relative };
            self.visit_child(child, end, letter)?;
        }
        Some(())
    }

    fn visit(&mut self, at: usize) -> Option<()> {
        let id = *self.file.get(at)?;
        let bit = 1 << (at % 8);
        let slot = &mut self.visited[at / 8];
        if *slot & bit != 0 {
            return None;
        }
        *slot |= bit;
        match id {
            0x00..=0x7f => self.leaf(id, at),
            0xc0..=0xc3 => self.lookup(id, at),
            0xe0..=0xff => self.list(id, at),
            _ => None,
        }
    }
}

/// Reconstructs the affix tables and dictionary rows in Hunspell's ordinary file format.
/// The trie and table layout are the published Chromium BDict format.
pub fn expand(bytes: &[u8]) -> Result<(String, String), &'static str> {
    let parse = || -> Option<(String, String)> {
        if bytes.len() > MAX_BYTES || bytes.get(..4) != Some(b"BDic") {
            return None;
        }
        let version = number(bytes, 4, 2)?;
        let aff = number(bytes, 8, 4)?;
        let dic = number(bytes, 12, 4)?;
        match version {
            1 if aff >= 16 => {}
            2 if aff >= 32 && bytes.get(16..32)? == &Md5::digest(bytes.get(aff..)?)[..] => {}
            _ => return None,
        }
        let groups = number(bytes, aff, 4)?;
        let rules = number(bytes, aff + 4, 4)?;
        let replacements = number(bytes, aff + 8, 4)?;
        let other = number(bytes, aff + 12, 4)?;
        if aff + 16 > groups {
            return None;
        }
        let aliases = table(bytes.get(groups..rules)?)?;
        let definitions = table(bytes.get(rules..replacements)?)?;
        let substitutions = table(bytes.get(replacements..other)?)?;
        let options = table(bytes.get(other..dic)?)?;
        let (substitutions, unpaired) = substitutions.as_chunks::<2>();
        if !unpaired.is_empty() {
            return None;
        }
        if let Some(declared) = aliases.first() {
            if declared.strip_prefix("AF ")?.trim().parse::<usize>().ok()? != aliases.len() - 1 {
                return None;
            }
        }
        let mut affix = String::from("SET UTF-8\n");
        for line in &options {
            if line.starts_with("FLAG ") {
                writeln!(affix, "{line}").ok()?;
            }
        }
        for line in aliases.iter().chain(&definitions) {
            writeln!(affix, "{line}").ok()?;
        }
        if !substitutions.is_empty() {
            writeln!(affix, "REP {}", substitutions.len()).ok()?;
            for [from, to] in substitutions {
                writeln!(
                    affix,
                    "REP {} {}",
                    from.replace(' ', "_"),
                    to.replace(' ', "_")
                )
                .ok()?;
            }
        }
        for line in options {
            if !line.starts_with("SET ") && !line.starts_with("FLAG ") {
                writeln!(affix, "{line}").ok()?;
            }
        }
        let mut dictionary = Dictionary {
            file: bytes,
            visited: vec![0; bytes.len().div_ceil(8)],
            prefix: Vec::new(),
            entries: String::new(),
            count: 0,
            aliases: aliases.len().saturating_sub(1),
        };
        dictionary.visit(dic)?;
        if dictionary.count == 0 {
            return None;
        }
        let mut plain = format!("{}\n", dictionary.count);
        plain.push_str(&dictionary.entries);
        Some((affix, plain))
    };
    parse().ok_or(FORMAT)
}
