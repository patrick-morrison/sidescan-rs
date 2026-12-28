// Lowrance SL2 and SL3. All positions and geometric calculations use f64. The only
// retained sample data is combined sidescan. Read the auxiliary channels on demand.
use rayon::prelude::*;
use serde::Deserialize;
use std::{
    collections::BTreeMap,
    fs::File,
    io::{BufReader, Read},
    path::Path,
    sync::Arc,
};
type Result<T> = std::result::Result<T, String>;
const FT: f64 = 0.3048;
const RAD: f64 = std::f64::consts::PI / 180.;
#[derive(Clone, Deserialize)]
pub struct Pick {
    i: usize,
    d: f64,
}
#[derive(Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Settings {
    auto: f64,
    gain: f64,
    contrast: f64,
    denoise: usize,
    heading: f64,
    offset: f64,
    layback: f64,
    smooth: f64,
    mask: f64,
    outer: f64,
    min_speed: f64,
    max_turn: f64,
    side: String,
    method: String,
    bottom: String,
    picks: Vec<Pick>,
    exclude: Vec<[usize; 2]>,
}
#[derive(Default, Clone, Copy)]
struct Echo {
    pos: u64,
    len: usize,
    range: f64,
}
#[derive(Default, Clone, Copy)]
struct Ping {
    pos: u64,
    frame: u32,
    time: f64,
    range: f64,
    depth: f64,
    course: f64,
    speed: f64,
    lon: f64,
    lat: f64,
    edge: f64,
    strength: f64,
    temperature: f64,
    offset: usize,
    len: usize,
    aux: [Echo; 3],
    group: usize,
}
pub struct Log {
    file: File,
    pings: Vec<Ping>,
    samples: Vec<u8>,
    groups: usize,
    channels: BTreeMap<u16, usize>,
    warning: String,
}
impl Log {
    fn detect(pings: &mut [Ping], samples: &[u8]) {
        pings.par_iter_mut().for_each_init(Vec::<f64>::new, |s, q| {
            let b = &samples[q.offset..q.offset + q.len];
            let n = b.len() / 2;
            s.resize(n + 1, 0.);
            for j in 0..n {
                s[j + 1] = s[j] + (b[n + j] as f64 + b[n - 1 - j] as f64) * 0.5
            }
            let w = ((n as f64 * 0.45 / q.range).round() as usize)
                .max(4)
                .min(n / 8);
            for j in (w.max((n as f64 * 0.055) as usize)..n - 2 * w).step_by(2) {
                let d = (0.5 * s[j + w] + 0.25 * s[j + 2 * w] - 1.75 * s[j] + s[j - w]) / w as f64;
                if d > q.strength {
                    q.edge = j as f64 * q.range / n as f64;
                    q.strength = d
                }
            }
        });
    }

    fn data(&self, i: usize) -> &[u8] {
        let q = self.pings[i];
        &self.samples[q.offset..q.offset + q.len]
    }
    pub fn open(
        path: &Path,
        progress: impl Fn(u64, u64) -> bool,
        preview: impl Fn(Self),
    ) -> Result<Self> {
        let f = File::open(path).map_err(|e| e.to_string())?;
        let meta = f.metadata().map_err(|e| e.to_string())?;
        let size = meta.len();
        if !meta.is_file() || size < 152 {
            return Err("Choose a Lowrance SL2 or SL3 recording.".into());
        }
        let streaming = is_cloud(&meta);
        let mut reader = BufReader::with_capacity(if streaming { 256 << 10 } else { 2 << 20 }, &f);
        let mut published = 0;
        let mut published_at = std::time::Instant::now();
        let mut next_preview = 1 << 20;
        let mut head = [0u8; 168];
        let mut buf = [0u8; 65536];
        reader
            .read_exact(&mut head[..8])
            .map_err(|e| e.to_string())?;
        let sl3 = match u16::from_le_bytes([head[0], head[1]]) {
            2 => false,
            3 => true,
            _ => return Err("Expected a Lowrance SL2 or SL3 log.".into()),
        };
        let header = if sl3 { 168 } else { 144 };
        let prefix = if sl3 { 16 } else { 144 };
        let at = |old, new| if sl3 { new } else { old };
        let mut pings: Vec<Ping> = Vec::with_capacity((size / 16000).min(200000) as usize);
        let mut samples = Vec::with_capacity((size / 5).min(384 << 20) as usize);
        let mut channels = BTreeMap::new();
        let mut groups = BTreeMap::new();
        let mut aux = [Echo::default(); 3];
        let (mut pos, mut start, mut last, mut next) = (8u64, 0, 0, 0);
        let mut warning = String::new();
        while pos < size {
            if pos >= next {
                if !progress(pos, size) {
                    return Err("Closed".into());
                }
                next = pos + if streaming { 1 << 20 } else { 32 << 20 };
                // Slow file-provider reads must not hold back the first usable frame.
                // Bound duplicate storage and throttle partial rebuilds.
                if streaming
                    && pos >= next_preview
                    && pos + 1024 * 1024 < size
                    && pings.len() >= published + 32
                    && samples.len() <= 128 << 20
                    && (published == 0 || published_at.elapsed().as_millis() >= 1500)
                {
                    let mut prefix = Self {
                        file: f.try_clone().map_err(|e| e.to_string())?,
                        pings: pings.clone(),
                        samples: samples.clone(),
                        groups: groups.len(),
                        channels: channels.clone(),
                        warning: "Streaming".into(),
                    };
                    Self::detect(&mut prefix.pings, &prefix.samples);
                    preview(prefix);
                    published = pings.len();
                    published_at = std::time::Instant::now();
                    next_preview = pos + if pos < 8 << 20 { 2 << 20 } else { 8 << 20 };
                }
            }
            if pos + prefix as u64 > size {
                warning = "Incomplete final frame omitted.".into();
                break;
            }
            reader
                .read_exact(&mut head[..prefix])
                .map_err(|e| e.to_string())?;
            let short = |k: usize| u16::from_le_bytes([head[k], head[k + 1]]);
            let len = short(at(28, 8)) as usize;
            let ch = short(at(32, 12));
            if len < prefix
                || u32::from_le_bytes(head[..4].try_into().unwrap()) != pos as u32
                || pos + len as u64 > size
            {
                warning = format!("Stopped at byte {pos}. Invalid or incomplete frame.");
                break;
            }
            *channels.entry(ch).or_insert(0) += 1;
            // Auxiliary SL3 records can have shorter headers. Never decode
            // their payload as a sonar frame or consume bytes of the next ping.
            if ch > 2 && ch != 5 {
                reader
                    .read_exact(&mut buf[..len - prefix])
                    .map_err(|e| e.to_string())?;
                pos += len as u64;
                continue;
            }
            if len < header {
                warning = format!("Short sonar header at byte {pos}");
                break;
            }
            reader
                .read_exact(&mut head[prefix..header])
                .map_err(|e| e.to_string())?;
            let u = |k: usize| u16::from_le_bytes([head[k], head[k + 1]]);
            let v = |k: usize| u32::from_le_bytes(head[k..k + 4].try_into().unwrap());
            let fl = |k| f32::from_bits(v(k)) as f64;
            let n = if sl3 { v(44) as usize } else { u(34) as usize };
            if n > len - header {
                warning = format!("Invalid echo length at byte {pos}");
                break;
            }
            let range = fl(at(44, 24)) * FT;
            if ch <= 2 && n > 0 && range > 0. {
                aux[ch as usize] = Echo {
                    pos: pos + header as u64,
                    len: n,
                    range,
                }
            }
            if ch == 5 && n >= 32 && n % 2 == 0 && range > 0.1 && range < 2000. {
                if (fl(at(40, 20)) * FT + range).abs() > 0.1 {
                    return Err("Asymmetric channel 5 range is not supported.".into());
                }
                let ms = v(at(140, 124));
                if pings.is_empty() {
                    start = ms
                }
                if ms < last {
                    return Err(format!("Sidescan clock reset at byte {pos}."));
                }
                last = ms;
                let x = v(at(108, 92)) as i32;
                let y = v(at(112, 96)) as i32;
                let mut lon = x as f64 / 6356752.3142 / RAD;
                let mut lat = (y as f64 / 6356752.3142).sinh().atan() / RAD;
                if (x == 0 && y == 0) || lon.abs() > 180. || lat.abs() >= 85. {
                    lon = f64::NAN;
                    lat = f64::NAN
                }
                let ng = groups.len();
                let group = *groups.entry((range * 10.).round() as u32).or_insert(ng);
                let offset = samples.len();
                samples.resize(offset + n, 0);
                reader
                    .read_exact(&mut samples[offset..])
                    .map_err(|e| e.to_string())?;
                if len > header + n {
                    reader
                        .read_exact(&mut buf[..len - header - n])
                        .map_err(|e| e.to_string())?;
                }
                pings.push(Ping {
                    pos,
                    frame: v(at(36, 16)),
                    time: (ms - start) as f64 / 1000.,
                    range,
                    depth: fl(at(64, 48)) * FT,
                    course: fl(at(120, 104)),
                    speed: fl(at(100, 84)),
                    temperature: fl(at(104, 88)),
                    lon,
                    lat,
                    offset,
                    len: n,
                    group,
                    aux: aux.map(|a| {
                        if pos + header as u64 - a.pos < 65536 {
                            a
                        } else {
                            Echo::default()
                        }
                    }),
                    ..Ping::default()
                });
            } else {
                reader
                    .read_exact(&mut buf[..len - header])
                    .map_err(|e| e.to_string())?;
            }
            pos += len as u64;
        }
        if pings.is_empty() {
            return Err(if warning.is_empty() {
                "No combined sidescan channel in this log.".into()
            } else {
                warning
            });
        }
        Self::detect(&mut pings, &samples);
        drop(reader);
        progress(size, size);
        Ok(Self {
            file: f,
            pings,
            samples,
            groups: groups.len(),
            channels,
            warning,
        })
    }
}
#[derive(Clone, Copy, Default)]
struct Nav {
    x: f64,
    y: f64,
    angle: f64,
    bed: f64,
    flag: u8,
    turn: f64,
    dist: f64,
    good: bool,
    along: f64,
    lon: f64,
    lat: f64,
    heading: f64,
    usable: bool,
    limit: f64,
}
pub struct Session {
    pub log: Arc<Log>,
    nav: Vec<Nav>,
    curves: Vec<[f64; 192]>,
    mx: f64,
    my: f64,
}
impl Session {
    pub fn prepare(log: Arc<Log>, o: &Settings) -> Self {
        let r = &log.pings;
        let n = r.len();
        let (lon, lat) = r
            .iter()
            .find(|q| q.lon.is_finite())
            .map(|q| (q.lon, q.lat))
            .unwrap_or_default();
        let a = lat * RAD;
        let mx = 111412.84 * a.cos() - 93.5 * (3. * a).cos() + 0.118 * (5. * a).cos();
        let my = 111132.92 - 559.82 * (2. * a).cos() + 1.175 * (4. * a).cos();
        let dt = (r[n - 1].time / n as f64).max(0.04);
        let radius = ((o.smooth / dt).round() as usize).min(80);
        let mut edits = o.picks.clone();
        edits.sort_by_key(|k| k.i);
        let mut p: Vec<Nav> = (0..n)
            .into_par_iter()
            .map(|i| {
                let q = r[i];
                let valid = |d: f64| d > 0.15 && d < q.range;
                let mut depth = if valid(q.depth) { q.depth } else { 0. };
                let mut flag = 1;
                if o.bottom != "log" {
                    let mut ds = [0.; 11];
                    let mut es = [0.; 11];
                    let (mut m, mut k) = (0, 0);
                    for b in &r[i.saturating_sub(5)..n.min(i + 6)] {
                        if valid(b.depth) {
                            ds[m] = b.depth;
                            m += 1
                        }
                        if valid(b.edge) && b.strength > 13. {
                            es[k] = b.edge;
                            k += 1
                        }
                    }
                    ds[..m].sort_unstable_by(f64::total_cmp);
                    let mid = ds[m / 2];
                    if depth > 0. && m >= 5 && (depth - mid).abs() > 0.55 {
                        depth = mid;
                        flag = 2
                    }
                    if k >= 5 && (depth == 0. || o.bottom == "detect") {
                        es[..k].sort_unstable_by(f64::total_cmp);
                        let edge = es[k / 2];
                        if es[..k].iter().filter(|e| (**e - edge).abs() < 0.42).count() >= 5 {
                            depth = edge;
                            flag = 3
                        }
                    }
                    if depth == 0. && m >= 4 {
                        depth = mid;
                        flag = 2
                    }
                }
                let j = edits.partition_point(|a| a.i <= i);
                if j > 0 {
                    let a = &edits[j - 1];
                    if i == a.i {
                        depth = a.d;
                        flag = 4
                    } else if let Some(b) = edits.get(j) {
                        depth = a.d + (b.d - a.d) * (i - a.i) as f64 / (b.i - a.i) as f64;
                        flag = 4
                    }
                }
                if depth == 0. || !valid(depth + o.offset) {
                    depth = 0.;
                    flag = 0
                } else {
                    depth += o.offset
                }
                let (mut x, mut y, mut ss, mut cc, mut total) = (0., 0., 0., 0., 0.);
                for b in &r[i.saturating_sub(radius)..n.min(i + radius + 1)] {
                    let t = (b.time - q.time).abs();
                    if !b.lon.is_finite() || t > o.smooth + 0.01 {
                        continue;
                    }
                    let w = 1. - t / (o.smooth + 0.1);
                    x += (b.lon - lon) * mx * w;
                    y += (b.lat - lat) * my * w;
                    total += w;
                    if b.course.is_finite() {
                        let (sn, cs) = b.course.sin_cos();
                        ss += sn * w;
                        cc += cs * w
                    }
                }
                Nav {
                    x: x / total,
                    y: y / total,
                    angle: ss.atan2(cc),
                    bed: depth,
                    flag,
                    good: q.lon.is_finite() && total > 0.,
                    limit: (q.range * q.range - depth * depth).max(0.).sqrt(),
                    ..Nav::default()
                }
            })
            .collect();
        let step = ((1. / dt).round() as usize).max(1);
        for i in 0..n {
            let a = i.saturating_sub(step);
            let b = (i + step).min(n - 1);
            let dx = p[b].x - p[a].x;
            let dy = p[b].y - p[a].y;
            let delta = p[b].angle - p[a].angle;
            let h = if r[i].course.is_finite() {
                p[i].angle
            } else {
                dx.atan2(dy)
            } + o.heading * RAD;
            let seconds = (r[b].time - r[a].time).max(0.01);
            let turn = (delta.sin().atan2(delta.cos()) / RAD).abs() / seconds;
            let speed = dx.hypot(dy) / seconds;
            let prev = p[i.saturating_sub(1)];
            let v = &mut p[i];
            v.turn = turn;
            v.heading = h;
            v.lon = lon + (v.x - o.layback * h.sin()) / mx;
            v.lat = lat + (v.y - o.layback * h.cos()) / my;
            v.usable = v.good
                && v.bed > 0.
                && speed < 20.
                && speed >= o.min_speed * 0.514444
                && turn <= o.max_turn
                && !o.exclude.iter().any(|[a, b]| i >= *a && i <= *b);
            if i > 0 {
                let d = (v.x - prev.x).hypot(v.y - prev.y);
                let t = r[i].time - r[i - 1].time;
                let d = if d <= 20. * t + 1. { d } else { 0. };
                v.dist = prev.dist + d;
                let speed = r[i].speed * 0.514444 * t;
                v.along = prev.along
                    + if d > 0. {
                        d
                    } else if speed.is_finite() && speed != 0. {
                        speed
                    } else {
                        0.05
                    }
                    .clamp(0.045, 4.);
            }
        }
        let mut curves = vec![[0.; 192]; log.groups];
        let mut counts = vec![0; log.groups];
        for (i, q) in r.iter().enumerate().step_by(3) {
            if p[i].bed == 0. {
                continue;
            }
            let a = &mut curves[q.group];
            let b = log.data(i);
            let mid = b.len() / 2;
            let g = p[i].limit / 96.;
            for j in 0..96 {
                let x = (j as f64 + 0.5) * g;
                let k = ((x * x + p[i].bed * p[i].bed).sqrt() * mid as f64 / q.range) as usize;
                if k < mid {
                    a[j] += b[mid - 1 - k].min(140) as f64;
                    a[96 + j] += b[mid + k].min(140) as f64;
                }
            }
            counts[q.group] += 1;
        }
        for (a, num) in curves.iter_mut().zip(counts) {
            let old = *a;
            for (j, x) in a.iter_mut().enumerate() {
                let base = j / 96 * 96;
                let samples = &old[j.saturating_sub(3).max(base)..(j + 4).min(base + 96)];
                *x = if num > 8 {
                    (80. - samples.iter().sum::<f64>() / (num * samples.len()) as f64)
                        .clamp(-40., 40.)
                } else {
                    0.
                };
            }
        }
        Self {
            log,
            nav: p,
            curves,
            mx,
            my,
        }
    }
    // Binary column arrays avoid serialising hundreds of thousands of JSON objects.
    pub fn columns(&self, full: bool) -> Vec<u8> {
        let r = &self.log.pings;
        let p = &self.nav;
        let mut out = Vec::with_capacity(1024 + r.len() * 8 * if full { 21 } else { 9 });
        let header=serde_json::json!({"n":r.len(),"mx":self.mx,"my":self.my,"channels":self.log.channels,"warn":self.log.warning}).to_string();
        out.extend_from_slice(&(header.len() as u32).to_le_bytes());
        out.extend_from_slice(header.as_bytes());
        out.resize(out.len().next_multiple_of(8), 0);
        macro_rules! column {($list:expr,$($field:ident),*)=>{$(for v in $list{out.extend_from_slice(&(v.$field as f64).to_le_bytes());})*}}
        if full {
            column!(
                r,
                time,
                frame,
                pos,
                range,
                depth,
                course,
                speed,
                lon,
                lat,
                edge,
                strength,
                temperature
            );
        }
        column!(p, bed, turn, dist, along, lon, lat, heading);
        for v in p {
            out.push(v.flag)
        }
        for v in p {
            out.push(v.good as u8)
        }
        for v in p {
            out.push(v.usable as u8)
        }
        out
    }
}
#[derive(Deserialize)]
pub struct Scan {
    pub w: usize,
    pub rows: Vec<i32>,
    pub range: f64,
    pub mode: String,
    #[serde(default)]
    pub centre: f64,
}
#[derive(Deserialize, Clone)]
pub struct Grid {
    pub w: usize,
    pub h: usize,
    pub bbox: [f64; 4],
    pub lo: usize,
    pub hi: usize,
}
struct Beam<'a> {
    b: &'a [u8],
    curve: &'a [f64; 192],
    range: f64,
}
impl Beam<'_> {
    #[inline(always)]
    fn intensity(&self, o: &Settings, port: bool, slant: f64, frac: f64) -> f64 {
        let mid = self.b.len() / 2;
        let k = ((slant * mid as f64 / self.range) as usize).min(mid - 1);
        let ix = if port { mid - 1 - k } else { mid + k };
        let mut v = self.b[ix] as f64;
        let d = o.denoise.min(k).min(mid - 1 - k).min(6);
        for z in 1..=d {
            v += self.b[ix - z] as f64 + self.b[ix + z] as f64
        }
        v /= (1 + 2 * d) as f64;
        if frac >= 0. {
            let t = (frac * 96.).min(95.) + if port { 0. } else { 96. };
            let j = t as usize;
            let a = self.curve[j];
            let next = self.curve[(j + 1).min(191)];
            v += (a + (next - a) * (t - j as f64)) * o.auto / 100.;
        }
        (116. + (v - 80.) * o.contrast * 0.033 + o.gain * 2.).clamp(1., 255.)
    }
}
impl Session {
    fn beam(&self, i: usize) -> Beam<'_> {
        let q = &self.log.pings[i];
        Beam {
            b: self.log.data(i),
            range: q.range,
            curve: &self.curves[q.group],
        }
    }
    pub fn scan(&self, o: &Settings, g: &Scan) -> Result<Vec<u8>> {
        let h = g.rows.len();
        let w = g.w;
        if w == 0 || h == 0 || w > 16384 || h > 16384 || w * h > 24000000 {
            return Err("Invalid image size".into());
        }
        let mut data = vec![0; w * h];
        let flat = g.mode == "flat";
        let aux = match g.mode.as_str() {
            "primary" => Some(0),
            "secondary" => Some(1),
            "down" => Some(2),
            _ => None,
        };
        data.par_chunks_mut(w * 16)
            .enumerate()
            .try_for_each(|(block, chunk)| -> Result<()> {
                let mut prev = -2;
                let mut auxbuf = Vec::new();
                for (y, &row) in g.rows[block * 16..]
                    .iter()
                    .take(chunk.len() / w)
                    .enumerate()
                {
                    if row == prev && y > 0 {
                        chunk.copy_within((y - 1) * w..y * w, y * w);
                        continue;
                    }
                    prev = row;
                    let i = row as usize;
                    if i >= self.nav.len() {
                        continue;
                    }
                    let v = self.nav[i];
                    if flat && v.bed == 0. {
                        continue;
                    }
                    let line = &mut chunk[y * w..(y + 1) * w];
                    if let Some(channel) = aux {
                        let a = self.log.pings[i].aux[channel];
                        if a.len == 0 {
                            continue;
                        }
                        auxbuf.resize(a.len, 0);
                        read_at(&self.log.file, &mut auxbuf, a.pos).map_err(|e| e.to_string())?;
                        let n = a.len.min(640);
                        for (x, val) in line.iter_mut().enumerate() {
                            let j = (x as f64 / w as f64 * g.range / a.range * n as f64) as usize;
                            if j < n {
                                *val = ((auxbuf[j * a.len / n] as f64 - 70.) * o.contrast * 0.022
                                    + 105.
                                    + o.gain * 2.)
                                    .clamp(1., 255.) as u8;
                            }
                        }
                        continue;
                    }
                    let beam = self.beam(i);
                    let max = v.limit * o.outer / 100.;
                    let left = o.side != "starboard";
                    let right = o.side != "port";
                    for (x, val) in line.iter_mut().enumerate() {
                        let a = g.centre + ((x as f64 + 0.5) / w as f64 * 2. - 1.) * g.range;
                        let slant = if flat {
                            (a * a + v.bed * v.bed).sqrt()
                        } else {
                            a.abs()
                        };
                        if slant >= beam.range
                            || flat && ((a < 0. && !left) || (a > 0. && !right) || a.abs() > max)
                        {
                            continue;
                        }
                        *val = beam.intensity(
                            o,
                            a < 0.,
                            slant,
                            if flat { a.abs() / v.limit } else { -1. },
                        ) as u8;
                    }
                }
                Ok(())
            })?;
        Ok(data)
    }
    // Independent horizontal stripes keep accumulation in original ping order.
    // Cull each projected beam against the stripe before sampling.
    pub fn mosaic(&self, o: &Settings, g: &Grid) -> Result<Vec<u8>> {
        let Grid {
            w,
            h,
            bbox: [west, south, east, north],
            lo,
            hi,
        } = *g;
        if w < 2
            || h < 2
            || w > 50000
            || h > 50000
            || w * h > 24000000
            || hi >= self.nav.len()
            || lo > hi
            || east <= west
            || north <= south
        {
            return Err("Invalid raster extent".into());
        }
        let xs = w as f64 / (east - west);
        let ys = h as f64 / (north - south);
        let kx = xs / self.mx;
        let ky = ys / self.my;
        let step = 0.76 / kx.max(ky);
        if !step.is_finite() || step < 0.0001 || o.mask < 0. || o.outer > 100. {
            return Err("Invalid grid spacing or limits".into());
        }
        let best = o.method == "best";
        struct Swath {
            i: usize,
            x: f64,
            y: f64,
            cx: f64,
            cy: f64,
            dx: f64,
            dy: f64,
            ux: f64,
            uy: f64,
        }
        let mut lines = Vec::new();
        for i in lo..=hi {
            let v = self.nav[i];
            if !v.usable {
                continue;
            }
            let x = (v.lon - west) * xs - 0.5;
            let y = (north - v.lat) * ys - 0.5;
            if x < -v.limit * kx - 2.
                || x > w as f64 + v.limit * kx + 2.
                || y < -v.limit * ky - 2.
                || y > h as f64 + v.limit * ky + 2.
            {
                continue;
            }
            let cx = v.heading.cos() * kx;
            let cy = v.heading.sin() * ky;
            let mut line = Swath {
                i,
                x,
                y,
                cx,
                cy,
                dx: 0.,
                dy: 0.,
                ux: 0.,
                uy: 0.,
            };
            if i < hi
                && self.nav[i + 1].usable
                && self.log.pings[i + 1].time - self.log.pings[i].time < 0.5
            {
                let b = self.nav[i + 1];
                let dx = (b.lon - v.lon) * xs;
                let dy = (v.lat - b.lat) * ys;
                if (dx / kx).hypot(dy / ky) < 1.4 {
                    line.dx = dx;
                    line.dy = dy;
                    line.ux = b.heading.cos() * kx - cx;
                    line.uy = b.heading.sin() * ky - cy
                }
            }
            lines.push(line)
        }
        let mut out = vec![0; w * h];
        let stripe = h.div_ceil(48).clamp(12, 128);
        out.par_chunks_mut(w * stripe)
            .enumerate()
            .for_each(|(block, bytes)| {
                let y0 = block * stripe;
                let y1 = y0 + bytes.len() / w;
                let mut acc = vec![[0f32; 2]; bytes.len()];
                for &Swath {
                    i,
                    x,
                    y,
                    cx,
                    cy,
                    dx,
                    dy,
                    ux,
                    uy,
                } in &lines
                {
                    let v = self.nav[i];
                    let end = v.limit * o.outer / 100.;
                    let pad = dy.abs() + end * uy.abs() + 2.;
                    if y + cy.abs() * end + pad < y0 as f64 || y - cy.abs() * end - pad > y1 as f64
                    {
                        continue;
                    }
                    let beam = self.beam(i);
                    for sign in [-1., 1.] {
                        if sign < 0. && o.side == "starboard" || sign > 0. && o.side == "port" {
                            continue;
                        }
                        let (mut start, mut stop) = (o.mask, end);
                        for (origin, slope, lower, upper) in [
                            (y, sign * cy, y0 as f64 - pad, y1 as f64 + pad),
                            (
                                x,
                                sign * cx,
                                -dx.abs() - end * ux.abs() - 2.,
                                w as f64 + dx.abs() + end * ux.abs() + 2.,
                            ),
                        ] {
                            if slope.abs() > 1e-12 {
                                let l = (lower - origin) / slope;
                                let u = (upper - origin) / slope;
                                start = start.max(l.min(u));
                                stop = stop.min(l.max(u))
                            }
                        }
                        if start > stop {
                            continue;
                        }
                        let first = ((start - o.mask) / step).floor() as usize;
                        let last = ((stop - o.mask) / step).floor() as usize;
                        for k in first..=last {
                            let range = o.mask + k as f64 * step;
                            let a = sign * range;
                            let base = x + cx * a;
                            let top = y + cy * a;
                            let vx = dx + ux * a;
                            let vy = dy + uy * a;
                            let count = (1 + vx.abs().max(vy.abs()) as usize).min(14);
                            if top.max(top + vy) < y0 as f64 - 1. || top.min(top + vy) >= y1 as f64
                            {
                                continue;
                            }
                            let val = beam.intensity(
                                o,
                                a < 0.,
                                (range * range + v.bed * v.bed).sqrt(),
                                range / v.limit,
                            );
                            let wt = 1f64
                                .min((range - o.mask + 0.3) / 4.)
                                .min((end - range + 0.3) / 5.)
                                / (1. + 0.1 * v.turn);
                            for j in 0..count {
                                let u = base + vx * j as f64 / count as f64;
                                let z = top + vy * j as f64 / count as f64;
                                if u < 0. || z < 0. || u >= (w - 1) as f64 || z >= (h - 1) as f64 {
                                    continue;
                                }
                                let col = u as usize;
                                let row = z as usize;
                                let fx = u - col as f64;
                                let fy = z - row as f64;
                                for (line, wy) in [(row, 1. - fy), (row + 1, fy)] {
                                    if line < y0 || line >= y1 {
                                        continue;
                                    }
                                    let ii = (line - y0) * w + col;
                                    for (k, wx) in [(ii, 1. - fx), (ii + 1, fx)] {
                                        let a = &mut acc[k];
                                        let weight = wx * wy * wt;
                                        if best {
                                            if weight > a[1] as f64 {
                                                *a = [(val * weight) as f32, weight as f32]
                                            }
                                        } else {
                                            a[0] = (a[0] as f64 + val * weight) as f32;
                                            a[1] = (a[1] as f64 + weight) as f32
                                        }
                                    }
                                }
                            }
                        }
                    }
                }
                for (v, [value, weight]) in bytes.iter_mut().zip(acc) {
                    if weight > 0.001 {
                        *v = (value as f64 / weight as f64).round() as u8
                    }
                }
            });
        Ok(out)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::{fs, time::Instant};
    #[test]
    fn reference() {
        let Ok(path) = std::env::var("SL2_REFERENCE") else {
            println!("Set SL2_REFERENCE to run a full recording");
            return;
        };
        let read = |name: &str| fs::read(Path::new(&path).join(name)).unwrap();
        let params: serde_json::Value = serde_json::from_slice(&read("parameters.json")).unwrap();
        let o: Settings = serde_json::from_value(params["options"].clone()).unwrap();
        let g: Grid = serde_json::from_value(params["g"].clone()).unwrap();
        let start = Instant::now();
        let log = Log::open(
            Path::new(params["file"].as_str().unwrap()),
            |_, _| true,
            |_| {},
        )
        .unwrap();
        let loaded = start.elapsed();
        let s = Session::prepare(Arc::new(log), &o);
        println!(
            "read + detect {:?}, ready {:?}, {} pings",
            loaded,
            start.elapsed(),
            s.nav.len()
        );
        let packet = s.columns(true);
        println!(
            "ready including {} binary bytes: {:?}",
            packet.len(),
            start.elapsed()
        );
        assert_eq!(s.nav.len(), params["n"].as_u64().unwrap() as usize);
        let mut scan = Scan {
            w: 840,
            rows: vec![0; 670],
            range: 30.,
            mode: "flat".into(),
            centre: 0.,
        };
        let now = Instant::now();
        let begin = 22000.min(s.nav.len() / 2);
        for i in begin..begin + 100 {
            for (y, k) in scan.rows.iter_mut().enumerate() {
                let t = s.nav[i].along + (335. - y as f64) * 60. / 840.;
                *k = s.nav.partition_point(|v| v.along < t).min(s.nav.len() - 1) as i32;
            }
            std::hint::black_box(s.scan(&o, &scan).unwrap());
        }
        println!("Mean scan {:?}", now.elapsed() / 100);
        let now = Instant::now();
        let pixels = s.mosaic(&o, &g).unwrap();
        println!("Local map {:?}", now.elapsed());
        let check = |name: &str, a: &[u8]| {
            let b = read(name);
            assert_eq!(a.len(), b.len());
            let count = a.iter().zip(&b).filter(|(x, y)| x != y).count();
            let max = a.iter().zip(&b).map(|(x, y)| x.abs_diff(*y)).max().unwrap();
            println!(
                "{name}: {count} differing bytes of {}, largest difference {max}",
                a.len()
            );
            (count, max)
        };
        let m = check("map", &pixels);
        scan.rows = serde_json::from_value(params["rows"].clone()).unwrap();
        for mode in ["flat", "raw", "down", "primary", "secondary"] {
            scan.mode = mode.into();
            assert_eq!(check(mode, &s.scan(&o, &scan).unwrap()).0, 0);
        }
        assert_eq!(
            check(
                "eligible",
                &s.nav.iter().map(|v| v.usable as u8).collect::<Vec<_>>()
            )
            .0,
            0
        );
        assert_eq!(
            check("flags", &s.nav.iter().map(|v| v.flag).collect::<Vec<_>>()).0,
            0
        );
        assert!(m.0 < 50 && m.1 <= 1);
    }
}

pub fn is_cloud(meta: &std::fs::Metadata) -> bool {
    #[cfg(unix)]
    {
        use std::os::unix::fs::MetadataExt;
        meta.blocks() * 512 < meta.len()
    }
    #[cfg(windows)]
    {
        use std::os::windows::fs::MetadataExt;
        meta.file_attributes() & (0x1000 | 0x40000 | 0x400000) != 0
    }
}
#[cfg(unix)]
fn read_at(file: &File, out: &mut [u8], offset: u64) -> std::io::Result<()> {
    use std::os::unix::fs::FileExt;
    file.read_exact_at(out, offset)
}
#[cfg(windows)]
fn read_at(file: &File, mut out: &mut [u8], mut offset: u64) -> std::io::Result<()> {
    use std::os::windows::fs::FileExt;
    while !out.is_empty() {
        let n = file.seek_read(out, offset)?;
        if n == 0 {
            return Err(std::io::ErrorKind::UnexpectedEof.into());
        }
        out = &mut out[n..];
        offset += n as u64;
    }
    Ok(())
}

// Join only consecutive eligible swaths. Triangulating before union keeps
// folds in a turn from cutting holes in adjacent passes.
impl Session {
    pub fn footprints(&self, o: &Settings, limits: [usize; 2]) -> Vec<serde_json::Value> {
        use i_overlay::{core::fill_rule::FillRule, float::simplify::SimplifyShape};
        use serde_json::json;
        let mut lines = Vec::new();
        let mut line = Vec::new();
        let mut cells = Vec::new();
        let ping = &self.log.pings;
        let round = |n: f64| (n * 1e8).round() / 1e8;
        let edge = |v: &Nav, g: f64| {
            [
                round(v.lon + v.heading.cos() * g / self.mx),
                round(v.lat - v.heading.sin() * g / self.my),
            ]
        };
        for (i, v) in self.nav.iter().enumerate() {
            if !v.good || (i > 0 && ping[i].time - ping[i - 1].time > 1.) {
                if line.len() > 1 {
                    lines.push(std::mem::take(&mut line));
                }
                line.clear();
            }
            if v.good {
                let xy = edge(v, 0.);
                if line.last() != Some(&xy) {
                    line.push(xy)
                }
            }
            if i < limits[0] || i >= limits[1] || !v.usable || i + 1 >= ping.len() {
                continue;
            }
            let b = &self.nav[i + 1];
            if !b.usable
                || ping[i + 1].time - ping[i].time >= 0.5
                || ((b.lon - v.lon) * self.mx).hypot((b.lat - v.lat) * self.my) >= 1.4
            {
                continue;
            }
            let end = v.limit * o.outer / 100.;
            let next = b.limit * o.outer / 100.;
            if end <= o.mask || next <= o.mask {
                continue;
            }
            for sign in [-1., 1.] {
                if (sign < 0. && o.side == "starboard") || (sign > 0. && o.side == "port") {
                    continue;
                }
                let a = edge(v, sign * o.mask);
                let c = edge(v, sign * end);
                let d = edge(b, sign * next);
                let e = edge(b, sign * o.mask);
                for [x, y, z] in [[a, c, d], [a, d, e]] {
                    let cross = (y[0] - x[0]) * (z[1] - x[1]) - (y[1] - x[1]) * (z[0] - x[0]);
                    if cross.abs() > 1e-20 {
                        cells.push(if cross > 0. {
                            vec![x, y, z]
                        } else {
                            vec![z, y, x]
                        })
                    }
                }
            }
        }
        if line.len() > 1 {
            lines.push(line)
        }
        let track = match lines.len() {
            0 => serde_json::Value::Null,
            1 => json!({"type":"LineString","coordinates":lines[0]}),
            _ => json!({"type":"MultiLineString","coordinates":lines}),
        };
        let mut polygons = if cells.is_empty() {
            vec![]
        } else {
            cells.simplify_shape(FillRule::NonZero)
        };
        for ring in polygons.iter_mut().flatten() {
            ring.push(ring[0])
        }
        let coverage = if polygons.is_empty() {
            serde_json::Value::Null
        } else {
            json!({"type":"MultiPolygon","coordinates":polygons})
        };
        vec![
            json!({"type":"Feature","properties":{"kind":"track","pings":self.nav.len()},"geometry":track}),
            json!({"type":"Feature","properties":{"kind":"coverage","first_ping":limits[0],"last_ping":limits[1]},"geometry":coverage}),
        ]
    }
}
