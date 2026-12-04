import Foundation

/// JavaScript's `Array.prototype.sort` as V8 runs it: TimSort, ported from V8's third_party/v8/builtins/array-sort.tq.
/// Use it where the web sorts with a comparator that is not a total order (spec 37): any other sort can land on a
/// different order for the same input, so the iPhone would build different lessons from the same notes.
public enum JSSort {
    /// `compare` returns a negative number, zero or a positive number, like a JavaScript comparator.
    public static func sorted<T>(_ items: [T], by compare: (T, T) -> Int) -> [T] {
        withoutActuallyEscaping(compare) { compare in
            var s = State(work: items, compare: compare)
            s.sort()
            return s.work
        }
    }

    static let minGallopWins = 7

    struct State<T> {
        var work: [T]
        let compare: (T, T) -> Int
        var minGallop = JSSort.minGallopWins
        var runs: [(base: Int, length: Int)] = []

        mutating func sort() {
            let length = work.count
            guard length >= 2 else { return }
            var remaining = length, low = 0
            let minRun = Self.minRunLength(length)
            while remaining != 0 {
                var current = countAndMakeRun(low, low + remaining)
                if current < minRun {
                    let forced = min(minRun, remaining)
                    binaryInsertionSort(low, low + current, low + forced)
                    current = forced
                }
                runs.append((low, current))
                mergeCollapse()
                low += current
                remaining -= current
            }
            mergeForceCollapse()
        }

        static func minRunLength(_ nArg: Int) -> Int {
            var n = nArg, r = 0
            while n >= 64 { r |= n & 1; n >>= 1 }
            return n + r
        }

        mutating func countAndMakeRun(_ lowArg: Int, _ high: Int) -> Int {
            let low = lowArg + 1
            if low == high { return 1 }
            var runLength = 2
            let elementLow = work[low]
            let descending = compare(elementLow, work[low - 1]) < 0
            var previous = elementLow
            var idx = low + 1
            while idx < high {
                let current = work[idx]
                let order = compare(current, previous)
                if descending ? order >= 0 : order < 0 { break }
                previous = current
                runLength += 1
                idx += 1
            }
            if descending { work[lowArg..<(lowArg + runLength)].reverse() }
            return runLength
        }

        mutating func binaryInsertionSort(_ low: Int, _ startArg: Int, _ high: Int) {
            var start = low == startArg ? startArg + 1 : startArg
            while start < high {
                var left = low, right = start
                let pivot = work[start]
                while left < right {
                    let mid = left + ((right - left) >> 1)
                    if compare(pivot, work[mid]) < 0 { right = mid } else { left = mid + 1 }
                }
                var p = start
                while p > left { work[p] = work[p - 1]; p -= 1 }
                work[left] = pivot
                start += 1
            }
        }

        func invariantHolds(_ n: Int) -> Bool {
            if n < 2 { return true }
            return runs[n - 2].length > runs[n - 1].length + runs[n].length
        }

        mutating func mergeCollapse() {
            while runs.count > 1 {
                var n = runs.count - 2
                if !invariantHolds(n + 1) || !invariantHolds(n) {
                    if runs[n - 1].length < runs[n + 1].length { n -= 1 }
                    mergeAt(n)
                } else if runs[n].length <= runs[n + 1].length {
                    mergeAt(n)
                } else {
                    break
                }
            }
        }

        mutating func mergeForceCollapse() {
            while runs.count > 1 {
                var n = runs.count - 2
                if n > 0 && runs[n - 1].length < runs[n + 1].length { n -= 1 }
                mergeAt(n)
            }
        }

        mutating func mergeAt(_ i: Int) {
            var baseA = runs[i].base, lengthA = runs[i].length
            let baseB = runs[i + 1].base
            var lengthB = runs[i + 1].length
            runs[i].length = lengthA + lengthB
            runs.remove(at: i + 1)
            // Where does B start in A? Elements of A before that are already in place.
            let k = gallopRight(work, key: work[baseB], base: baseA, length: lengthA, hint: 0)
            baseA += k
            lengthA -= k
            if lengthA == 0 { return }
            // Where does A end in B? Elements of B after that are already in place.
            lengthB = gallopLeft(work, key: work[baseA + lengthA - 1], base: baseB, length: lengthB, hint: lengthB - 1)
            if lengthB == 0 { return }
            if lengthA <= lengthB { mergeLow(baseA, lengthA, baseB, lengthB) } else { mergeHigh(baseA, lengthA, baseB, lengthB) }
        }

        /// The leftmost place in `a[base..<base+length]` for `key` (before any equal elements).
        func gallopLeft(_ a: [T], key: T, base: Int, length: Int, hint: Int) -> Int {
            var lastOfs = 0, offset = 1
            if compare(a[base + hint], key) < 0 {
                let maxOfs = length - hint
                while offset < maxOfs {
                    if compare(a[base + hint + offset], key) >= 0 { break }
                    lastOfs = offset
                    offset = (offset << 1) + 1
                }
                if offset > maxOfs { offset = maxOfs }
                lastOfs += hint
                offset += hint
            } else {
                let maxOfs = hint + 1
                while offset < maxOfs {
                    if compare(a[base + hint - offset], key) < 0 { break }
                    lastOfs = offset
                    offset = (offset << 1) + 1
                }
                if offset > maxOfs { offset = maxOfs }
                let tmp = lastOfs
                lastOfs = hint - offset
                offset = hint - tmp
            }
            lastOfs += 1
            while lastOfs < offset {
                let m = lastOfs + ((offset - lastOfs) >> 1)
                if compare(a[base + m], key) < 0 { lastOfs = m + 1 } else { offset = m }
            }
            return offset
        }

        /// The rightmost place in `a[base..<base+length]` for `key` (after any equal elements).
        func gallopRight(_ a: [T], key: T, base: Int, length: Int, hint: Int) -> Int {
            var lastOfs = 0, offset = 1
            if compare(key, a[base + hint]) < 0 {
                let maxOfs = hint + 1
                while offset < maxOfs {
                    if compare(key, a[base + hint - offset]) >= 0 { break }
                    lastOfs = offset
                    offset = (offset << 1) + 1
                }
                if offset > maxOfs { offset = maxOfs }
                let tmp = lastOfs
                lastOfs = hint - offset
                offset = hint - tmp
            } else {
                let maxOfs = length - hint
                while offset < maxOfs {
                    if compare(key, a[base + hint + offset]) < 0 { break }
                    lastOfs = offset
                    offset = (offset << 1) + 1
                }
                if offset > maxOfs { offset = maxOfs }
                lastOfs += hint
                offset += hint
            }
            lastOfs += 1
            while lastOfs < offset {
                let m = lastOfs + ((offset - lastOfs) >> 1)
                if compare(key, a[base + m]) < 0 { offset = m } else { lastOfs = m + 1 }
            }
            return offset
        }

        /// V8's Copy within the work array: backwards when the target is to the right, so overlaps are safe.
        mutating func move(from src: Int, to dst: Int, count: Int) {
            guard count > 0 else { return }
            if src < dst {
                var j = count - 1
                while j >= 0 { work[dst + j] = work[src + j]; j -= 1 }
            } else {
                for j in 0..<count { work[dst + j] = work[src + j] }
            }
        }

        enum End { case succeed, copyRest }

        /// Merges A and B left to right; A (the shorter run) goes to a temporary array.
        mutating func mergeLow(_ baseA: Int, _ lengthAArg: Int, _ baseB: Int, _ lengthBArg: Int) {
            var lengthA = lengthAArg, lengthB = lengthBArg
            let temp = Array(work[baseA..<(baseA + lengthA)])
            var dest = baseA, cursorTemp = 0, cursorB = baseB
            work[dest] = work[cursorB]; dest += 1; cursorB += 1
            var end = End.succeed
            body: do {
                lengthB -= 1
                if lengthB == 0 { end = .succeed; break body }
                if lengthA == 1 { end = .copyRest; break body }
                var minGallop = self.minGallop
                while true {
                    var winsA = 0, winsB = 0
                    // One element at a time until one run wins consistently.
                    while true {
                        if compare(work[cursorB], temp[cursorTemp]) < 0 {
                            work[dest] = work[cursorB]; dest += 1; cursorB += 1
                            winsB += 1; lengthB -= 1; winsA = 0
                            if lengthB == 0 { end = .succeed; break body }
                            if winsB >= minGallop { break }
                        } else {
                            work[dest] = temp[cursorTemp]; dest += 1; cursorTemp += 1
                            winsA += 1; lengthA -= 1; winsB = 0
                            if lengthA == 1 { end = .copyRest; break body }
                            if winsA >= minGallop { break }
                        }
                    }
                    // Galloping.
                    minGallop += 1
                    var first = true
                    while winsA >= JSSort.minGallopWins || winsB >= JSSort.minGallopWins || first {
                        first = false
                        minGallop = max(1, minGallop - 1)
                        self.minGallop = minGallop
                        winsA = gallopRight(temp, key: work[cursorB], base: cursorTemp, length: lengthA, hint: 0)
                        if winsA > 0 {
                            for j in 0..<winsA { work[dest + j] = temp[cursorTemp + j] }
                            dest += winsA; cursorTemp += winsA; lengthA -= winsA
                            if lengthA == 1 { end = .copyRest; break body }
                            // Impossible with a consistent comparator, which this need not be.
                            if lengthA == 0 { end = .succeed; break body }
                        }
                        work[dest] = work[cursorB]; dest += 1; cursorB += 1
                        lengthB -= 1
                        if lengthB == 0 { end = .succeed; break body }
                        winsB = gallopLeft(work, key: temp[cursorTemp], base: cursorB, length: lengthB, hint: 0)
                        if winsB > 0 {
                            move(from: cursorB, to: dest, count: winsB)
                            dest += winsB; cursorB += winsB; lengthB -= winsB
                            if lengthB == 0 { end = .succeed; break body }
                        }
                        work[dest] = temp[cursorTemp]; dest += 1; cursorTemp += 1
                        lengthA -= 1
                        if lengthA == 1 { end = .copyRest; break body }
                    }
                    minGallop += 1
                    self.minGallop = minGallop
                }
            }
            switch end {
            case .succeed:
                for j in 0..<max(0, lengthA) { work[dest + j] = temp[cursorTemp + j] }
            case .copyRest:
                // The last element of A belongs at the end of the merge.
                move(from: cursorB, to: dest, count: lengthB)
                work[dest + lengthB] = temp[cursorTemp]
            }
        }

        /// Merges A and B right to left; B (the shorter run) goes to a temporary array.
        mutating func mergeHigh(_ baseA: Int, _ lengthAArg: Int, _ baseB: Int, _ lengthBArg: Int) {
            var lengthA = lengthAArg, lengthB = lengthBArg
            let temp = Array(work[baseB..<(baseB + lengthB)])
            var dest = baseB + lengthB - 1, cursorTemp = lengthB - 1, cursorA = baseA + lengthA - 1
            work[dest] = work[cursorA]; dest -= 1; cursorA -= 1
            var end = End.succeed
            body: do {
                lengthA -= 1
                if lengthA == 0 { end = .succeed; break body }
                if lengthB == 1 { end = .copyRest; break body }
                var minGallop = self.minGallop
                while true {
                    var winsA = 0, winsB = 0
                    while true {
                        if compare(temp[cursorTemp], work[cursorA]) < 0 {
                            work[dest] = work[cursorA]; dest -= 1; cursorA -= 1
                            winsA += 1; lengthA -= 1; winsB = 0
                            if lengthA == 0 { end = .succeed; break body }
                            if winsA >= minGallop { break }
                        } else {
                            work[dest] = temp[cursorTemp]; dest -= 1; cursorTemp -= 1
                            winsB += 1; lengthB -= 1; winsA = 0
                            if lengthB == 1 { end = .copyRest; break body }
                            if winsB >= minGallop { break }
                        }
                    }
                    minGallop += 1
                    var first = true
                    while winsA >= JSSort.minGallopWins || winsB >= JSSort.minGallopWins || first {
                        first = false
                        minGallop = max(1, minGallop - 1)
                        self.minGallop = minGallop
                        var k = gallopRight(work, key: temp[cursorTemp], base: baseA, length: lengthA, hint: lengthA - 1)
                        winsA = lengthA - k
                        if winsA > 0 {
                            dest -= winsA; cursorA -= winsA
                            move(from: cursorA + 1, to: dest + 1, count: winsA)
                            lengthA -= winsA
                            if lengthA == 0 { end = .succeed; break body }
                        }
                        work[dest] = temp[cursorTemp]; dest -= 1; cursorTemp -= 1
                        lengthB -= 1
                        if lengthB == 1 { end = .copyRest; break body }
                        k = gallopLeft(temp, key: work[cursorA], base: 0, length: lengthB, hint: lengthB - 1)
                        winsB = lengthB - k
                        if winsB > 0 {
                            dest -= winsB; cursorTemp -= winsB
                            for j in 0..<winsB { work[dest + 1 + j] = temp[cursorTemp + 1 + j] }
                            lengthB -= winsB
                            if lengthB == 1 { end = .copyRest; break body }
                            // Impossible with a consistent comparator, which this need not be.
                            if lengthB == 0 { end = .succeed; break body }
                        }
                        work[dest] = work[cursorA]; dest -= 1; cursorA -= 1
                        lengthA -= 1
                        if lengthA == 0 { end = .succeed; break body }
                    }
                    minGallop += 1
                    self.minGallop = minGallop
                }
            }
            switch end {
            case .succeed:
                if lengthB > 0 { for j in 0..<lengthB { work[dest - (lengthB - 1) + j] = temp[j] } }
            case .copyRest:
                // The first element of B belongs at the front of the merge.
                dest -= lengthA; cursorA -= lengthA
                move(from: cursorA + 1, to: dest + 1, count: lengthA)
                work[dest] = temp[cursorTemp]
            }
        }
    }
}
