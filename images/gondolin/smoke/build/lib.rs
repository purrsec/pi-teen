pub fn add(a: u64, b: u64) -> u64 { a + b }
pub fn double(x: u64) -> u64 { add(x, x) }

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn it_works() { assert_eq!(double(21), 42); }
}
